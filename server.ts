import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from './src/db/index.ts';
import {
  approvalLogs,
  auditLogs,
  campaigns,
  courses,
  emailLogs,
  emailRecipients,
  emailTemplates,
  enrollments,
  inboundEmails,
  learners,
  suppressionList,
  systemSettings,
  users,
} from './src/db/schema.ts';
import { ensureSandboxSeedData } from './src/db/seed.ts';
import { requireAuth, requireRoles, type AuthRequest, type EffectiveActor } from './src/middleware/auth.ts';
import {
  ALLOWED_TEMPLATE_VARIABLES,
  escapeCsvCell,
  extractTemplateVariables,
  renderTemplateText,
  type UserRole,
} from './src/lib/shared-types.ts';
import {
  classifyInboundEmailWithAI,
  reviewCampaignContentWithAI,
} from './src/lib/gemini-server.ts';
import { getMailerMode, sendTransactionalEmail } from './src/lib/mailer.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '2mb' }));

const allowedOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  const origin = req.headers.origin;
  if (origin) {
    const allowAll = allowedOrigins.length === 0 || allowedOrigins.includes('*');
    if (allowAll || allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', allowAll ? origin : origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    }
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

async function writeAudit(
  actor: EffectiveActor,
  action: string,
  entityType: string,
  entityId: string,
  beforeValue: Record<string, unknown> | null,
  afterValue: Record<string, unknown> | null,
  source = 'WEB_APP',
) {
  await db.insert(auditLogs).values({
    actorId: actor.uid,
    actorName: actor.name,
    actorRole: actor.role,
    action,
    entityType,
    entityId,
    beforeValue,
    afterValue,
    source,
  });
}

function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

// Health endpoint (no DB probe)
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, mode: getMailerMode() });
});

// Readiness endpoint (verifies DB connectivity for Railway/cloud healthchecks)
app.get('/api/health/ready', async (_req, res) => {
  try {
    await db.execute(sql`SELECT 1`);
    res.json({ ok: true, db: 'connected', mode: getMailerMode() });
  } catch (error) {
    console.error('/api/health/ready DB check failed:', error);
    res.status(503).json({ ok: false, db: 'disconnected' });
  }
});

// Public Email Provider Webhook (Bounce / Complaint / Delivery updates)
app.post('/api/webhooks/email-events', async (req, res) => {
  try {
    const expectedSecret = process.env.EMAIL_WEBHOOK_SECRET?.trim();
    if (expectedSecret) {
      const provided = req.headers['x-webhook-secret'];
      if (provided !== expectedSecret) {
        res.status(401).json({ error: 'Invalid webhook secret' });
        return;
      }
    }

    const eventType = String(req.body?.type || '').toLowerCase();
    const data = req.body?.data || req.body || {};
    const providerMessageId = typeof data.email_id === 'string' ? data.email_id : typeof data.providerMessageId === 'string' ? data.providerMessageId : null;
    const recipientEmails: string[] = Array.isArray(data.to)
      ? data.to.map((e: unknown) => normalizeEmail(String(e)))
      : typeof data.email === 'string'
        ? [normalizeEmail(data.email)]
        : [];

    if (!eventType || (!providerMessageId && recipientEmails.length === 0)) {
      res.status(400).json({ error: 'Invalid webhook payload' });
      return;
    }

    const isBounce = eventType.includes('bounce');
    const isComplaint = eventType.includes('complain');

    if (isBounce || isComplaint) {
      const reason = isComplaint ? 'OPT_OUT' : 'HARD_BOUNCE';
      for (const email of recipientEmails) {
        if (!email) continue;
        await db
          .insert(suppressionList)
          .values({
            email,
            reason,
            source: 'WEBHOOK',
            note: `Auto-added from webhook event: ${eventType}`,
          })
          .onConflictDoNothing();
      }

      if (providerMessageId) {
        const matched = await db
          .select()
          .from(emailRecipients)
          .where(eq(emailRecipients.providerMessageId, providerMessageId))
          .limit(1);
        if (matched.length > 0) {
          const r = matched[0];
          await db
            .update(emailRecipients)
            .set({
              sendStatus: 'BOUNCED',
              lastError: `Webhook: ${eventType}`,
              updatedAt: new Date(),
            })
            .where(eq(emailRecipients.id, r.id));
          await db.insert(emailLogs).values({
            campaignId: r.campaignId,
            campaignVersion: r.campaignVersion,
            recipientId: r.id,
            learnerId: r.learnerId,
            email: r.email,
            idempotencyKey: r.idempotencyKey,
            eventType: 'BOUNCED',
            providerMessageId,
            errorCode: eventType,
            errorMessage: 'Webhook reported bounce/complaint',
          });
        }
      }
    }

    res.json({ ok: true, received: eventType });
  } catch (error) {
    console.error('/api/webhooks/email-events error:', error);
    res.status(500).json({ error: 'Webhook processing failed' });
  }
});

// All application API routes require Firebase ID Token verification
app.use('/api', requireAuth);

// Resolve current user + auto-seed sandbox once on first visit
app.get('/api/me', async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    await ensureSandboxSeedData(actor.realUid, actor.name);

    const personas =
      actor.realRole === 'SUPER_ADMIN'
        ? await db
            .select({
              id: users.id,
              uid: users.uid,
              name: users.name,
              email: users.email,
              role: users.role,
              isSandboxPersona: users.isSandboxPersona,
              linkedLearnerId: users.linkedLearnerId,
            })
            .from(users)
            .where(eq(users.status, 'ACTIVE'))
            .orderBy(users.id)
        : [];

    res.json({ actor, personas });
  } catch (error) {
    console.error('/api/me error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดข้อมูลผู้ใช้งานได้' });
  }
});

// Super Admin: Switch active test persona (persisted in DB, enforced server-side)
app.post('/api/me/switch-persona', async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    if (actor.realRole !== 'SUPER_ADMIN') {
      res.status(403).json({ error: 'เฉพาะ Super Admin เท่านั้นที่สลับมุมมองทดสอบบทบาทได้' });
      return;
    }

    const schema = z.object({ personaId: z.number().int().nullable() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'ข้อมูล personaId ไม่ถูกต้อง' });
      return;
    }

    const targetId =
      parsed.data.personaId === actor.realUserId ? null : parsed.data.personaId;

    if (targetId !== null) {
      const check = await db
        .select()
        .from(users)
        .where(eq(users.id, targetId))
        .limit(1);
      if (!check.length || check[0].status !== 'ACTIVE') {
        res.status(404).json({ error: 'ไม่พบบัญชีทดสอบที่ระบุ' });
        return;
      }
    }

    await db
      .update(users)
      .set({ activePersonaId: targetId, updatedAt: new Date() })
      .where(eq(users.id, actor.realUserId));

    res.json({ ok: true, activePersonaId: targetId });
  } catch (error) {
    console.error('switch-persona error:', error);
    res.status(500).json({ error: 'ไม่สามารถสลับบทบาททดสอบได้' });
  }
});

// Dashboard KPIs & Overview
app.get('/api/dashboard', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (_req: AuthRequest, res) => {
  try {
    const [
      courseList,
      learnerCountRes,
      campaignList,
      recipientStatsRes,
      inboundList,
      suppressionCountRes,
      recentApprovals,
      sheetsSetting,
    ] = await Promise.all([
      db.select().from(courses),
      db.select({ count: sql<number>`count(*)::int` }).from(learners),
      db.select().from(campaigns).orderBy(desc(campaigns.updatedAt)),
      db
        .select({
          sendStatus: emailRecipients.sendStatus,
          count: sql<number>`count(*)::int`,
        })
        .from(emailRecipients)
        .groupBy(emailRecipients.sendStatus),
      db.select().from(inboundEmails).orderBy(desc(inboundEmails.receivedAt)),
      db.select({ count: sql<number>`count(*)::int` }).from(suppressionList),
      db.select().from(approvalLogs).orderBy(desc(approvalLogs.timestamp)).limit(8),
      db.select().from(systemSettings).where(eq(systemSettings.key, 'google_sheets_config')).limit(1),
    ]);

    const statusCounts: Record<string, number> = {};
    for (const row of recipientStatsRes) {
      statusCounts[row.sendStatus] = row.count;
    }

    const totalAttempted =
      (statusCounts['SENT'] || 0) +
      (statusCounts['FAILED'] || 0) +
      (statusCounts['BOUNCED'] || 0);
    const deliveryRate =
      totalAttempted > 0
        ? Math.round(((statusCounts['SENT'] || 0) / totalAttempted) * 1000) / 10
        : 100;

    // Verify 100% approved before send (KPI from blueprint)
    const sentCampaigns = campaignList.filter((c) =>
      ['QUEUED', 'SENDING', 'SENT', 'PARTIALLY_FAILED'].includes(c.status),
    );
    const approvedBeforeSendCount = sentCampaigns.filter((c) => Boolean(c.approvedAt)).length;
    const approvalComplianceRate =
      sentCampaigns.length > 0
        ? Math.round((approvedBeforeSendCount / sentCampaigns.length) * 100)
        : 100;

    // Check duplicate idempotency keys (should always be 0)
    const duplicateCheck = await db.execute(
      sql`SELECT COUNT(*)::int AS dups FROM (SELECT idempotency_key FROM email_recipients GROUP BY idempotency_key HAVING COUNT(*) > 1) t`,
    );
    const duplicateCount = Number(
      (duplicateCheck.rows[0] as { dups?: number } | undefined)?.dups ?? 0,
    );

    res.json({
      summary: {
        totalCourses: courseList.length,
        totalLearners: learnerCountRes[0]?.count ?? 0,
        totalCampaigns: campaignList.length,
        pendingReviewCount: campaignList.filter((c) => c.status === 'PENDING_REVIEW').length,
        partiallyFailedCount: campaignList.filter((c) => c.status === 'PARTIALLY_FAILED').length,
        inboundNewCount: inboundList.filter((i) => i.reviewStatus === 'NEW' || i.reviewStatus === 'AI_SUGGESTED').length,
        suppressedCount: suppressionCountRes[0]?.count ?? 0,
        totalSent: statusCounts['SENT'] || 0,
        totalFailed: (statusCounts['FAILED'] || 0) + (statusCounts['BOUNCED'] || 0),
        deliveryRate,
        approvalComplianceRate,
        duplicatePreventionRate: duplicateCount === 0 ? 100 : 0,
      },
      pendingCampaigns: campaignList.filter((c) => c.status === 'PENDING_REVIEW').slice(0, 5),
      recentApprovals,
      googleSheetsConfig: sheetsSetting[0]?.value ?? null,
    });
  } catch (error) {
    console.error('/api/dashboard error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดข้อมูลภาพรวมได้' });
  }
});

// Courses + Learners + Enrollments
app.get('/api/courses', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (_req: AuthRequest, res) => {
  try {
    const courseRows = await db.select().from(courses).orderBy(courses.courseId);
    const enrollRows = await db.select().from(enrollments);
    const enriched = courseRows.map((c) => {
      const ce = enrollRows.filter((e) => e.courseId === c.courseId);
      return {
        ...c,
        confirmedCount: ce.filter((e) => e.enrollmentStatus === 'CONFIRMED').length,
        pendingCount: ce.filter((e) => e.enrollmentStatus === 'PENDING').length,
        completedCount: ce.filter((e) => e.enrollmentStatus === 'COMPLETED').length,
        cancelledCount: ce.filter((e) => e.enrollmentStatus === 'CANCELLED').length,
        totalEnrollments: ce.length,
      };
    });
    res.json({ courses: enriched });
  } catch (error) {
    console.error('/api/courses error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดข้อมูลหลักสูตรได้' });
  }
});

app.get('/api/learners', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
  try {
    const courseId = typeof req.query.courseId === 'string' ? req.query.courseId.trim() : '';
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';

    const [learnerRows, enrollRows, suppressRows, courseRows] = await Promise.all([
      db.select().from(learners).orderBy(learners.learnerId),
      db.select().from(enrollments),
      db.select().from(suppressionList),
      db.select().from(courses),
    ]);

    const suppressMap = new Map(suppressRows.map((s) => [s.email.toLowerCase(), s]));
    const courseMap = new Map(courseRows.map((c) => [c.courseId, c.courseName]));

    const result = learnerRows
      .map((l) => {
        const lEnrolls = enrollRows
          .filter((e) => e.learnerId === l.learnerId)
          .map((e) => ({
            ...e,
            courseName: courseMap.get(e.courseId) || e.courseId,
          }));
        const suppression = suppressMap.get(l.email.toLowerCase()) || null;
        return {
          ...l,
          enrollments: lEnrolls,
          suppressed: Boolean(suppression),
          suppressionReason: suppression?.reason ?? null,
        };
      })
      .filter((l) => {
        if (!courseId && !statusFilter) return true;
        return l.enrollments.some((e) => {
          const matchCourse = !courseId || e.courseId === courseId;
          const matchStatus = !statusFilter || e.enrollmentStatus === statusFilter;
          return matchCourse && matchStatus;
        });
      });

    res.json({ learners: result });
  } catch (error) {
    console.error('/api/learners error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดข้อมูลผู้เรียนได้' });
  }
});

// Simulate pulling & validating a batch from upstream Admin Platform API (with Reconciliation & Exception Report)
app.post('/api/learners/sync-platform', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const incomingBatch = [
      { learnerId: 'LRN-1013', name: '  จิรวัฒน์ ศิลปากร  ', email: '  Jirawat.S@Example.com ', phone: '086-112-3344', courseId: 'CRS-2026-01', enrollmentStatus: 'CONFIRMED' },
      { learnerId: 'LRN-1014', name: 'นฤมล พัฒนาการ', email: 'naruemon.bad-email', phone: '089-998-7766', courseId: 'CRS-2026-01', enrollmentStatus: 'CONFIRMED' },
      { learnerId: 'LRN-1015', name: 'กิตติศักดิ์ ซ้ำอีเมล', email: 'kamonchanok.l@example.com', phone: '082-000-1111', courseId: 'CRS-2026-01', enrollmentStatus: 'CONFIRMED' },
      { learnerId: 'LRN-1016', name: 'วิไลพร รุ่งเรือง', email: 'wilaiporn.r@example.com', phone: '095-443-2211', courseId: 'CRS-9999-XX', enrollmentStatus: 'CONFIRMED' },
      { learnerId: 'LRN-1017', name: 'อัครเดช ใจดี', email: 'akkaradet.j@example.com', phone: '081-556-7788', courseId: 'CRS-2026-02', enrollmentStatus: 'CONFIRMED' },
    ];

    const existingLearners = await db.select().from(learners);
    const existingCourses = await db.select().from(courses);
    const courseSet = new Set(existingCourses.map((c) => c.courseId));
    const existingEmailOwner = new Map(existingLearners.map((l) => [l.email.toLowerCase(), l.learnerId]));

    const report: Array<{
      learnerId: string;
      name: string;
      rawEmail: string;
      normalizedEmail: string;
      courseId: string;
      outcome: 'IMPORTED' | 'CLEANED_AND_IMPORTED' | 'REJECTED';
      reason: string;
    }> = [];

    let imported = 0;
    let rejected = 0;

    for (const row of incomingBatch) {
      const cleanName = row.name.trim();
      const normalizedEmail = normalizeEmail(row.email);
      const wasNormalized = cleanName !== row.name || normalizedEmail !== row.email;

      if (!isValidEmail(normalizedEmail)) {
        rejected++;
        report.push({
          learnerId: row.learnerId,
          name: cleanName,
          rawEmail: row.email,
          normalizedEmail,
          courseId: row.courseId,
          outcome: 'REJECTED',
          reason: 'รูปแบบอีเมลไม่ถูกต้อง',
        });
        continue;
      }

      if (!courseSet.has(row.courseId)) {
        rejected++;
        report.push({
          learnerId: row.learnerId,
          name: cleanName,
          rawEmail: row.email,
          normalizedEmail,
          courseId: row.courseId,
          outcome: 'REJECTED',
          reason: `ไม่พบรหัสหลักสูตร ${row.courseId} ในระบบ`,
        });
        continue;
      }

      const owner = existingEmailOwner.get(normalizedEmail);
      if (owner && owner !== row.learnerId) {
        rejected++;
        report.push({
          learnerId: row.learnerId,
          name: cleanName,
          rawEmail: row.email,
          normalizedEmail,
          courseId: row.courseId,
          outcome: 'REJECTED',
          reason: `อีเมลซ้ำกับผู้เรียนรหัส ${owner}`,
        });
        continue;
      }

      await db
        .insert(learners)
        .values({
          learnerId: row.learnerId,
          name: cleanName,
          email: normalizedEmail,
          phone: row.phone.trim(),
          status: 'ACTIVE',
          source: 'ADMIN_PLATFORM_API',
          syncedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: learners.learnerId,
          set: {
            name: cleanName,
            email: normalizedEmail,
            phone: row.phone.trim(),
            syncedAt: new Date(),
          },
        });

      await db
        .insert(enrollments)
        .values({
          enrollmentId: `ENR-${row.learnerId}-${row.courseId}`,
          learnerId: row.learnerId,
          courseId: row.courseId,
          enrollmentStatus: row.enrollmentStatus,
        })
        .onConflictDoNothing();

      existingEmailOwner.set(normalizedEmail, row.learnerId);
      imported++;
      report.push({
        learnerId: row.learnerId,
        name: cleanName,
        rawEmail: row.email,
        normalizedEmail,
        courseId: row.courseId,
        outcome: wasNormalized ? 'CLEANED_AND_IMPORTED' : 'IMPORTED',
        reason: wasNormalized
          ? 'ปรับแก้ช่องว่าง/ตัวพิมพ์เล็กอัตโนมัติก่อนนำเข้า'
          : 'ข้อมูลครบถ้วน นำเข้าสำเร็จ',
      });
    }

    await writeAudit(
      actor,
      'SYNC_PLATFORM_LEARNERS',
      'LEARNER_BATCH',
      `SYNC-${Date.now()}`,
      null,
      { total: incomingBatch.length, imported, rejected },
      'ADMIN_PLATFORM_API',
    );

    res.json({
      total: incomingBatch.length,
      imported,
      rejected,
      report,
    });
  } catch (error) {
    console.error('/api/learners/sync-platform error:', error);
    res.status(500).json({ error: 'เกิดข้อผิดพลาดระหว่างซิงก์ข้อมูลจากแพลตฟอร์มต้นทาง' });
  }
});

// Add a single learner manually (for quick testing)
app.post('/api/learners', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const schema = z.object({
      learnerId: z.string().min(3).max(40),
      name: z.string().min(1).max(120),
      email: z.string().email(),
      phone: z.string().max(40).optional().default(''),
      courseId: z.string().min(3),
      enrollmentStatus: z.enum(['CONFIRMED', 'PENDING', 'COMPLETED', 'CANCELLED']).default('CONFIRMED'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'กรุณากรอกข้อมูลผู้เรียนและอีเมลให้ถูกต้อง' });
      return;
    }

    const { learnerId, name, email, phone, courseId, enrollmentStatus } = parsed.data;
    const cleanEmail = normalizeEmail(email);
    const courseCheck = await db.select().from(courses).where(eq(courses.courseId, courseId)).limit(1);
    if (!courseCheck.length) {
      res.status(400).json({ error: 'ไม่พบหลักสูตรที่เลือก' });
      return;
    }

    await db
      .insert(learners)
      .values({
        learnerId: learnerId.trim().toUpperCase(),
        name: name.trim(),
        email: cleanEmail,
        phone: phone.trim(),
        status: 'ACTIVE',
        source: 'MANUAL_ENTRY',
      })
      .onConflictDoUpdate({
        target: learners.learnerId,
        set: { name: name.trim(), email: cleanEmail, phone: phone.trim(), syncedAt: new Date() },
      });

    await db
      .insert(enrollments)
      .values({
        enrollmentId: `ENR-${learnerId.trim().toUpperCase()}-${courseId}`,
        learnerId: learnerId.trim().toUpperCase(),
        courseId,
        enrollmentStatus,
      })
      .onConflictDoUpdate({
        target: [enrollments.learnerId, enrollments.courseId],
        set: { enrollmentStatus, updatedAt: new Date() },
      });

    await writeAudit(actor, 'UPSERT_LEARNER', 'LEARNER', learnerId.trim().toUpperCase(), null, {
      name: name.trim(),
      email: cleanEmail,
      courseId,
      enrollmentStatus,
    });

    res.status(201).json({ ok: true });
  } catch (error) {
    console.error('POST /api/learners error:', error);
    res.status(500).json({ error: 'ไม่สามารถบันทึกข้อมูลผู้เรียนได้' });
  }
});

// Email Templates
app.get('/api/templates', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (_req: AuthRequest, res) => {
  try {
    const rows = await db.select().from(emailTemplates).orderBy(desc(emailTemplates.updatedAt));
    res.json({ templates: rows });
  } catch (error) {
    console.error('/api/templates error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดแม่แบบอีเมลได้' });
  }
});

app.post('/api/templates', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const schema = z.object({
      templateId: z.string().min(3).max(40).optional(),
      name: z.string().min(2).max(160),
      category: z.enum(['ORIENTATION', 'REMINDER', 'SCHEDULE_CHANGE', 'FOLLOW_UP', 'GENERAL']).default('GENERAL'),
      subject: z.string().min(2).max(240),
      body: z.string().min(10).max(10000),
      status: z.enum(['ACTIVE', 'DRAFT', 'ARCHIVED']).default('ACTIVE'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'กรุณากรอกข้อมูลแม่แบบให้ครบถ้วน' });
      return;
    }

    const { templateId, name, category, subject, body, status } = parsed.data;
    const id = templateId?.trim().toUpperCase() || `TPL-${Date.now().toString().slice(-6)}`;
    const existing = await db.select().from(emailTemplates).where(eq(emailTemplates.templateId, id)).limit(1);

    if (existing.length > 0) {
      const nextVersion = existing[0].version + 1;
      const [updated] = await db
        .update(emailTemplates)
        .set({ name, category, subject, body, status, version: nextVersion, updatedBy: actor.name, updatedAt: new Date() })
        .where(eq(emailTemplates.templateId, id))
        .returning();
      await writeAudit(
        actor,
        'UPDATE_TEMPLATE',
        'EMAIL_TEMPLATE',
        id,
        { version: existing[0].version, subject: existing[0].subject },
        { version: nextVersion, subject },
      );
      res.json({ template: updated });
      return;
    }

    const [created] = await db
      .insert(emailTemplates)
      .values({
        templateId: id,
        name,
        category,
        subject,
        body,
        version: 1,
        status,
        updatedBy: actor.name,
      })
      .returning();
    await writeAudit(actor, 'CREATE_TEMPLATE', 'EMAIL_TEMPLATE', id, null, { name, category, version: 1 });
    res.status(201).json({ template: created });
  } catch (error) {
    console.error('POST /api/templates error:', error);
    res.status(500).json({ error: 'ไม่สามารถบันทึกแม่แบบอีเมลได้' });
  }
});

// Helper to compute recipient snapshot for a campaign
async function buildRecipientSnapshot(courseId: string, enrollmentStatuses: string[]) {
  const [enrollRows, learnerRows, suppressRows] = await Promise.all([
    db
      .select()
      .from(enrollments)
      .where(
        and(
          eq(enrollments.courseId, courseId),
          inArray(enrollments.enrollmentStatus, enrollmentStatuses),
        ),
      ),
    db.select().from(learners),
    db.select().from(suppressionList),
  ]);

  const learnerMap = new Map(learnerRows.map((l) => [l.learnerId, l]));
  const suppressMap = new Map(suppressRows.map((s) => [s.email.toLowerCase(), s]));
  const seenEmails = new Set<string>();

  const eligible: Array<{ learnerId: string; learnerName: string; email: string }> = [];
  const suppressed: Array<{ learnerId: string; learnerName: string; email: string; reason: string }> = [];
  const duplicates: Array<{ learnerId: string; email: string }> = [];

  for (const e of enrollRows) {
    const l = learnerMap.get(e.learnerId);
    if (!l || l.status !== 'ACTIVE') continue;
    const cleanEmail = normalizeEmail(l.email);
    if (seenEmails.has(cleanEmail)) {
      duplicates.push({ learnerId: l.learnerId, email: cleanEmail });
      continue;
    }
    seenEmails.add(cleanEmail);

    const sup = suppressMap.get(cleanEmail);
    if (sup) {
      suppressed.push({
        learnerId: l.learnerId,
        learnerName: l.name,
        email: cleanEmail,
        reason: `อยู่ใน SuppressionList (${sup.reason})`,
      });
    } else {
      eligible.push({ learnerId: l.learnerId, learnerName: l.name, email: cleanEmail });
    }
  }

  return { eligible, suppressed, duplicates };
}

// Preview recipient filtering before creating/updating a campaign
app.post('/api/campaigns/preview-recipients', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      courseId: z.string().min(1),
      enrollmentStatuses: z.array(z.string()).min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'กรุณาเลือกหลักสูตรและสถานะการลงทะเบียนอย่างน้อย 1 รายการ' });
      return;
    }
    const snapshot = await buildRecipientSnapshot(parsed.data.courseId, parsed.data.enrollmentStatuses);
    res.json(snapshot);
  } catch (error) {
    console.error('preview-recipients error:', error);
    res.status(500).json({ error: 'ไม่สามารถคำนวณรายชื่อผู้รับได้' });
  }
});

// List Campaigns
app.get('/api/campaigns', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (_req: AuthRequest, res) => {
  try {
    const [cmpRows, courseRows] = await Promise.all([
      db.select().from(campaigns).orderBy(desc(campaigns.updatedAt)),
      db.select().from(courses),
    ]);
    const courseMap = new Map(courseRows.map((c) => [c.courseId, c]));
    res.json({
      campaigns: cmpRows.map((c) => ({
        ...c,
        courseName: courseMap.get(c.courseId)?.courseName ?? c.courseId,
        courseVenue: courseMap.get(c.courseId)?.venue ?? '',
        courseStartDate: courseMap.get(c.courseId)?.startDate ?? '',
        courseEndDate: courseMap.get(c.courseId)?.endDate ?? '',
      })),
    });
  } catch (error) {
    console.error('/api/campaigns error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดรายการแคมเปญได้' });
  }
});

// Get single Campaign details + recipients + approval logs + email logs
app.get('/api/campaigns/:id', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
  try {
    const campaignId = req.params.id;
    const rows = await db.select().from(campaigns).where(eq(campaigns.campaignId, campaignId)).limit(1);
    if (!rows.length) {
      res.status(404).json({ error: 'ไม่พบแคมเปญนี้' });
      return;
    }
    const cmp = rows[0];
    const [courseRow, recipientRows, approvalRows, logRows] = await Promise.all([
      db.select().from(courses).where(eq(courses.courseId, cmp.courseId)).limit(1),
      db
        .select()
        .from(emailRecipients)
        .where(
          and(
            eq(emailRecipients.campaignId, campaignId),
            eq(emailRecipients.campaignVersion, cmp.version),
          ),
        )
        .orderBy(emailRecipients.id),
      db
        .select()
        .from(approvalLogs)
        .where(eq(approvalLogs.campaignId, campaignId))
        .orderBy(desc(approvalLogs.timestamp)),
      db
        .select()
        .from(emailLogs)
        .where(eq(emailLogs.campaignId, campaignId))
        .orderBy(desc(emailLogs.timestamp))
        .limit(100),
    ]);

    res.json({
      campaign: cmp,
      course: courseRow[0] ?? null,
      recipients: recipientRows,
      approvalLogs: approvalRows,
      emailLogs: logRows,
    });
  } catch (error) {
    console.error('/api/campaigns/:id error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดรายละเอียดแคมเปญได้' });
  }
});

// Create Campaign (DRAFT)
app.post('/api/campaigns', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const schema = z.object({
      name: z.string().min(2).max(160),
      objective: z.string().max(400).optional().default(''),
      courseId: z.string().min(1),
      templateId: z.string().min(1),
      enrollmentStatuses: z.array(z.string()).min(1),
      subjectSnapshot: z.string().min(2).max(240),
      bodySnapshot: z.string().min(10).max(10000),
      attachmentName: z.string().max(200).optional().default(''),
      batchSize: z.number().int().min(1).max(500).optional().default(50),
      rateLimitPerMin: z.number().int().min(1).max(600).optional().default(60),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'กรุณากรอกข้อมูลแคมเปญให้ครบถ้วน' });
      return;
    }

    const d = parsed.data;
    const snapshot = await buildRecipientSnapshot(d.courseId, d.enrollmentStatuses);
    const campaignId = `CMP-${new Date().getFullYear()}-${String(Math.floor(100 + Math.random() * 899))}`;

    const [created] = await db
      .insert(campaigns)
      .values({
        campaignId,
        name: d.name.trim(),
        objective: d.objective.trim(),
        courseId: d.courseId,
        templateId: d.templateId,
        enrollmentStatuses: d.enrollmentStatuses,
        subjectSnapshot: d.subjectSnapshot,
        bodySnapshot: d.bodySnapshot,
        attachmentName: d.attachmentName.trim(),
        version: 1,
        status: 'DRAFT',
        recipientCount: snapshot.eligible.length,
        skippedCount: snapshot.suppressed.length,
        batchSize: d.batchSize,
        rateLimitPerMin: d.rateLimitPerMin,
        createdById: actor.uid,
        createdByName: actor.name,
      })
      .returning();

    for (const r of snapshot.eligible) {
      await db
        .insert(emailRecipients)
        .values({
          campaignId,
          campaignVersion: 1,
          learnerId: r.learnerId,
          learnerName: r.learnerName,
          email: r.email,
          idempotencyKey: `${campaignId}:${r.learnerId}:v1`,
          sendStatus: 'PENDING',
        })
        .onConflictDoNothing();
    }
    for (const s of snapshot.suppressed) {
      await db
        .insert(emailRecipients)
        .values({
          campaignId,
          campaignVersion: 1,
          learnerId: s.learnerId,
          learnerName: s.learnerName,
          email: s.email,
          idempotencyKey: `${campaignId}:${s.learnerId}:v1`,
          sendStatus: 'SUPPRESSED',
          lastError: s.reason,
        })
        .onConflictDoNothing();
    }

    await writeAudit(actor, 'CREATE_CAMPAIGN', 'CAMPAIGN', campaignId, null, {
      name: created.name,
      courseId: created.courseId,
      version: 1,
      eligibleRecipients: snapshot.eligible.length,
      suppressedRecipients: snapshot.suppressed.length,
    });

    res.status(201).json({ campaign: created });
  } catch (error) {
    console.error('POST /api/campaigns error:', error);
    res.status(500).json({ error: 'ไม่สามารถสร้างแคมเปญได้' });
  }
});

// Edit Campaign (ENFORCES Blueprint Rule 4.2: Editing after APPROVED revokes approval & increments version!)
app.put('/api/campaigns/:id', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const campaignId = req.params.id;
    const rows = await db.select().from(campaigns).where(eq(campaigns.campaignId, campaignId)).limit(1);
    if (!rows.length) {
      res.status(404).json({ error: 'ไม่พบแคมเปญนี้' });
      return;
    }
    const current = rows[0];
    if (['SENDING', 'SENT', 'CANCELLED'].includes(current.status)) {
      res.status(400).json({ error: `ไม่สามารถแก้ไขแคมเปญในสถานะ ${current.status} ได้` });
      return;
    }

    const schema = z.object({
      name: z.string().min(2).max(160),
      objective: z.string().max(400).optional().default(''),
      enrollmentStatuses: z.array(z.string()).min(1),
      subjectSnapshot: z.string().min(2).max(240),
      bodySnapshot: z.string().min(10).max(10000),
      attachmentName: z.string().max(200).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'ข้อมูลแก้ไขไม่ถูกต้อง' });
      return;
    }

    const d = parsed.data;
    const wasApprovedOrLocked = ['APPROVED', 'QUEUED', 'PENDING_REVIEW', 'REJECTED'].includes(current.status);
    const nextVersion = wasApprovedOrLocked ? current.version + 1 : current.version;
    const snapshot = await buildRecipientSnapshot(current.courseId, d.enrollmentStatuses);

    const [updated] = await db
      .update(campaigns)
      .set({
        name: d.name.trim(),
        objective: d.objective.trim(),
        enrollmentStatuses: d.enrollmentStatuses,
        subjectSnapshot: d.subjectSnapshot,
        bodySnapshot: d.bodySnapshot,
        attachmentName: d.attachmentName.trim(),
        version: nextVersion,
        status: 'DRAFT',
        recipientCount: snapshot.eligible.length,
        skippedCount: snapshot.suppressed.length,
        sentCount: 0,
        failedCount: 0,
        approvedById: null,
        approvedByName: null,
        approvedAt: null,
        rejectedReason: null,
        checklistConfirmed: false,
        updatedAt: new Date(),
      })
      .where(eq(campaigns.campaignId, campaignId))
      .returning();

    // Clear old draft recipients only if same version; if new version, keep old version rows for audit history!
    if (nextVersion === current.version) {
      await db
        .delete(emailRecipients)
        .where(
          and(
            eq(emailRecipients.campaignId, campaignId),
            eq(emailRecipients.campaignVersion, current.version),
          ),
        );
    }

    for (const r of snapshot.eligible) {
      await db
        .insert(emailRecipients)
        .values({
          campaignId,
          campaignVersion: nextVersion,
          learnerId: r.learnerId,
          learnerName: r.learnerName,
          email: r.email,
          idempotencyKey: `${campaignId}:${r.learnerId}:v${nextVersion}`,
          sendStatus: 'PENDING',
        })
        .onConflictDoNothing();
    }
    for (const s of snapshot.suppressed) {
      await db
        .insert(emailRecipients)
        .values({
          campaignId,
          campaignVersion: nextVersion,
          learnerId: s.learnerId,
          learnerName: s.learnerName,
          email: s.email,
          idempotencyKey: `${campaignId}:${s.learnerId}:v${nextVersion}`,
          sendStatus: 'SUPPRESSED',
          lastError: s.reason,
        })
        .onConflictDoNothing();
    }

    if (current.status === 'APPROVED' || current.status === 'QUEUED') {
      await db.insert(approvalLogs).values({
        campaignId,
        campaignVersion: current.version,
        approverId: actor.uid,
        approverName: actor.name,
        approverRole: actor.role,
        decision: 'REVOKED_FOR_EDIT',
        reason: `มีการแก้ไขหลังอนุมัติ ระบบยกเลิกการอนุมัติ v${current.version} และสร้างฉบับร่าง v${nextVersion} อัตโนมัติ`,
        recipientSnapshotCount: snapshot.eligible.length,
      });
    }

    await writeAudit(
      actor,
      current.status === 'APPROVED' ? 'EDIT_AFTER_APPROVE_REVOKE' : 'UPDATE_CAMPAIGN',
      'CAMPAIGN',
      campaignId,
      { version: current.version, status: current.status },
      { version: nextVersion, status: 'DRAFT', eligible: snapshot.eligible.length },
    );

    res.json({
      campaign: updated,
      revokedPreviousApproval: current.status === 'APPROVED' || current.status === 'QUEUED',
    });
  } catch (error) {
    console.error('PUT /api/campaigns/:id error:', error);
    res.status(500).json({ error: 'ไม่สามารถแก้ไขแคมเปญได้' });
  }
});

// Submit Campaign for Admin Review
app.post('/api/campaigns/:id/submit', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const campaignId = req.params.id;
    const rows = await db.select().from(campaigns).where(eq(campaigns.campaignId, campaignId)).limit(1);
    if (!rows.length) {
      res.status(404).json({ error: 'ไม่พบแคมเปญนี้' });
      return;
    }
    const cmp = rows[0];
    if (!['DRAFT', 'REJECTED'].includes(cmp.status)) {
      res.status(400).json({ error: 'ส่งตรวจได้เฉพาะแคมเปญในสถานะฉบับร่างหรือไม่อนุมัติเท่านั้น' });
      return;
    }
    if (cmp.recipientCount === 0) {
      res.status(400).json({ error: 'ไม่พบผู้รับที่มีสิทธิ์ส่งในแคมเปญนี้' });
      return;
    }

    const [updated] = await db
      .update(campaigns)
      .set({ status: 'PENDING_REVIEW', checklistConfirmed: true, updatedAt: new Date() })
      .where(eq(campaigns.campaignId, campaignId))
      .returning();

    await db.insert(approvalLogs).values({
      campaignId,
      campaignVersion: cmp.version,
      approverId: actor.uid,
      approverName: actor.name,
      approverRole: actor.role,
      decision: 'SUBMITTED',
      reason: String(req.body?.note || 'ส่งตรวจสอบรายชื่อและเนื้อหาก่อนส่งออก'),
      recipientSnapshotCount: cmp.recipientCount,
    });

    await writeAudit(actor, 'SUBMIT_CAMPAIGN', 'CAMPAIGN', campaignId, { status: cmp.status }, { status: 'PENDING_REVIEW', version: cmp.version });
    res.json({ campaign: updated });
  } catch (error) {
    console.error('submit campaign error:', error);
    res.status(500).json({ error: 'ไม่สามารถส่งแคมเปญเข้าคิวตรวจสอบได้' });
  }
});

// Approve Campaign (STRICT RBAC + Four-Eyes Enforcement!)
app.post('/api/campaigns/:id/approve', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const campaignId = req.params.id;
    const schema = z.object({
      reason: z.string().max(400).optional().default('ตรวจสอบรายชื่อ เนื้อหา และไฟล์แนบถูกต้องครบถ้วน'),
      overrideFourEyes: z.boolean().optional().default(false),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'ข้อมูลไม่ถูกต้อง' });
      return;
    }

    const rows = await db.select().from(campaigns).where(eq(campaigns.campaignId, campaignId)).limit(1);
    if (!rows.length) {
      res.status(404).json({ error: 'ไม่พบแคมเปญนี้' });
      return;
    }
    const cmp = rows[0];
    if (cmp.status !== 'PENDING_REVIEW') {
      res.status(400).json({ error: 'อนุมัติได้เฉพาะแคมเปญที่อยู่ในสถานะรอตรวจสอบ (PENDING_REVIEW) เท่านั้น' });
      return;
    }

    const isSelfApproval = cmp.createdById === actor.uid;
    if (isSelfApproval) {
      if (actor.role !== 'SUPER_ADMIN' || !parsed.data.overrideFourEyes) {
        res.status(403).json({
          error:
            'ขัดกับหลักการ Four-eyes: ผู้สร้างแคมเปญไม่สามารถอนุมัติงานของตนเองได้ กรุณาให้ Admin ท่านอื่นอนุมัติ (หรือสลับบทบาททดสอบเป็น ดร.พิมพ์ใจ)',
          code: 'FOUR_EYES_VIOLATION',
        });
        return;
      }
      if (parsed.data.reason.trim().length < 10) {
        res.status(400).json({
          error: 'กรณี Super Admin ใช้ข้อยกเว้นอนุมัติงานตนเอง ต้องระบุเหตุผลตามนโยบายอย่างน้อย 10 ตัวอักษร',
        });
        return;
      }
    }

    const decision = isSelfApproval ? 'OVERRIDE_APPROVED' : 'APPROVED';
    const [updated] = await db
      .update(campaigns)
      .set({
        status: 'APPROVED',
        approvedById: actor.uid,
        approvedByName: actor.name,
        approvedAt: new Date(),
        rejectedReason: null,
        updatedAt: new Date(),
      })
      .where(eq(campaigns.campaignId, campaignId))
      .returning();

    await db.insert(approvalLogs).values({
      campaignId,
      campaignVersion: cmp.version,
      approverId: actor.uid,
      approverName: actor.name,
      approverRole: actor.role,
      decision,
      reason: parsed.data.reason.trim(),
      recipientSnapshotCount: cmp.recipientCount,
    });

    await writeAudit(actor, decision, 'CAMPAIGN', campaignId, { status: cmp.status }, {
      status: 'APPROVED',
      version: cmp.version,
      overrideFourEyes: isSelfApproval,
    });

    res.json({ campaign: updated, decision });
  } catch (error) {
    console.error('approve campaign error:', error);
    res.status(500).json({ error: 'ไม่สามารถอนุมัติแคมเปญได้' });
  }
});

// Reject Campaign (requires reason)
app.post('/api/campaigns/:id/reject', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const campaignId = req.params.id;
    const schema = z.object({ reason: z.string().min(5).max(500) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'กรุณาระบุเหตุผลในการไม่อนุมัติอย่างน้อย 5 ตัวอักษร' });
      return;
    }

    const rows = await db.select().from(campaigns).where(eq(campaigns.campaignId, campaignId)).limit(1);
    if (!rows.length) {
      res.status(404).json({ error: 'ไม่พบแคมเปญนี้' });
      return;
    }
    const cmp = rows[0];
    if (cmp.status !== 'PENDING_REVIEW') {
      res.status(400).json({ error: 'ปฏิเสธได้เฉพาะแคมเปญที่อยู่ในสถานะรอตรวจสอบเท่านั้น' });
      return;
    }

    const [updated] = await db
      .update(campaigns)
      .set({
        status: 'REJECTED',
        rejectedReason: parsed.data.reason.trim(),
        updatedAt: new Date(),
      })
      .where(eq(campaigns.campaignId, campaignId))
      .returning();

    await db.insert(approvalLogs).values({
      campaignId,
      campaignVersion: cmp.version,
      approverId: actor.uid,
      approverName: actor.name,
      approverRole: actor.role,
      decision: 'REJECTED',
      reason: parsed.data.reason.trim(),
      recipientSnapshotCount: cmp.recipientCount,
    });

    await writeAudit(actor, 'REJECT_CAMPAIGN', 'CAMPAIGN', campaignId, { status: cmp.status }, {
      status: 'REJECTED',
      reason: parsed.data.reason.trim(),
    });

    res.json({ campaign: updated });
  } catch (error) {
    console.error('reject campaign error:', error);
    res.status(500).json({ error: 'ไม่สามารถปฏิเสธแคมเปญได้' });
  }
});

// Sandboxed Send Execution (enforces APPROVED status + Idempotency Key + SuppressionList check!)
app.post('/api/campaigns/:id/send', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const campaignId = req.params.id;
    const simulateTempFailure = Boolean(req.body?.simulateTempFailure);
    const simulateBounce = Boolean(req.body?.simulateBounce);

    const rows = await db.select().from(campaigns).where(eq(campaigns.campaignId, campaignId)).limit(1);
    if (!rows.length) {
      res.status(404).json({ error: 'ไม่พบแคมเปญนี้' });
      return;
    }
    const cmp = rows[0];
    if (!['APPROVED', 'QUEUED'].includes(cmp.status) || !cmp.approvedAt) {
      res.status(403).json({
        error: 'ห้ามส่งออก! ระบบบังคับให้ส่งได้เฉพาะแคมเปญที่ผ่านการอนุมัติ (APPROVED) และล็อกเวอร์ชันแล้วเท่านั้น',
        code: 'APPROVAL_REQUIRED',
      });
      return;
    }

    const recipients = await db
      .select()
      .from(emailRecipients)
      .where(
        and(
          eq(emailRecipients.campaignId, campaignId),
          eq(emailRecipients.campaignVersion, cmp.version),
        ),
      )
      .orderBy(emailRecipients.id);

    const suppressRows = await db.select().from(suppressionList);
    const suppressMap = new Map(suppressRows.map((s) => [s.email.toLowerCase(), s]));

    let sentCount = 0;
    let failedCount = 0;
    let skippedCount = 0;
    let pendingIndex = 0;

    for (const r of recipients) {
      if (r.sendStatus === 'SENT') {
        sentCount++;
        await db.insert(emailLogs).values({
          campaignId,
          campaignVersion: cmp.version,
          recipientId: r.id,
          learnerId: r.learnerId,
          email: r.email,
          idempotencyKey: r.idempotencyKey,
          eventType: 'RETRY_SKIPPED_IDEMPOTENT',
          providerMessageId: r.providerMessageId,
          retryCount: r.retryCount,
          errorMessage: 'ข้ามรายการเนื่องจากส่งสำเร็จแล้ว (Idempotency Protection)',
        });
        continue;
      }
      if (r.sendStatus === 'SUPPRESSED' || r.sendStatus === 'CANCELLED') {
        skippedCount++;
        continue;
      }

      const sup = suppressMap.get(r.email.toLowerCase());
      if (sup) {
        skippedCount++;
        await db
          .update(emailRecipients)
          .set({ sendStatus: 'SUPPRESSED', lastError: `อยู่ใน SuppressionList (${sup.reason})`, updatedAt: new Date() })
          .where(eq(emailRecipients.id, r.id));
        await db.insert(emailLogs).values({
          campaignId,
          campaignVersion: cmp.version,
          recipientId: r.id,
          learnerId: r.learnerId,
          email: r.email,
          idempotencyKey: r.idempotencyKey,
          eventType: 'SUPPRESSED',
          errorMessage: sup.reason,
        });
        continue;
      }

      pendingIndex++;
      // Optional test toggles to demonstrate temporary failure retry & hard bounce auto-suppression
      if (simulateTempFailure && pendingIndex === 1) {
        failedCount++;
        await db
          .update(emailRecipients)
          .set({
            sendStatus: 'FAILED',
            retryCount: r.retryCount + 1,
            lastError: 'TEMP_421: Provider rate limit exceeded (จำลองสำหรับทดสอบ Retry)',
            updatedAt: new Date(),
          })
          .where(eq(emailRecipients.id, r.id));
        await db.insert(emailLogs).values({
          campaignId,
          campaignVersion: cmp.version,
          recipientId: r.id,
          learnerId: r.learnerId,
          email: r.email,
          idempotencyKey: r.idempotencyKey,
          eventType: 'FAILED',
          errorCode: 'TEMP_421',
          errorMessage: 'Provider rate limit exceeded (simulated)',
          retryCount: r.retryCount + 1,
        });
        continue;
      }

      if (simulateBounce && pendingIndex === 2) {
        failedCount++;
        await db
          .update(emailRecipients)
          .set({
            sendStatus: 'BOUNCED',
            lastError: 'SMTP_550: Mailbox unavailable (Hard Bounce)',
            updatedAt: new Date(),
          })
          .where(eq(emailRecipients.id, r.id));
        await db
          .insert(suppressionList)
          .values({
            email: r.email.toLowerCase(),
            reason: 'HARD_BOUNCE',
            source: `CAMPAIGN:${campaignId}`,
            note: 'เพิ่มอัตโนมัติจากการตีกลับถาวรในโหมด Sandbox',
          })
          .onConflictDoNothing();
        await db.insert(emailLogs).values({
          campaignId,
          campaignVersion: cmp.version,
          recipientId: r.id,
          learnerId: r.learnerId,
          email: r.email,
          idempotencyKey: r.idempotencyKey,
          eventType: 'BOUNCED',
          errorCode: 'SMTP_550',
          errorMessage: 'Hard bounce — auto added to SuppressionList',
        });
        continue;
      }

      // Deliver via configured Email Provider (Resend) or Sandbox simulation
      const courseRows = await db.select().from(courses).where(eq(courses.courseId, cmp.courseId)).limit(1);
      const course = courseRows[0];
      const vars = {
        learner_name: r.learnerName,
        learner_id: r.learnerId,
        course_name: course?.courseName ?? cmp.courseId,
        course_id: cmp.courseId,
        start_date: course?.startDate ?? '',
        end_date: course?.endDate ?? '',
        venue: course?.venue ?? '',
        contact_email: process.env.EMAIL_FROM || 'support@mailflow.edu',
      };
      const sendResult = await sendTransactionalEmail({
        to: r.email,
        subject: renderTemplateText(cmp.subjectSnapshot, vars),
        text: renderTemplateText(cmp.bodySnapshot, vars),
        idempotencyKey: r.idempotencyKey,
        campaignId,
        campaignVersion: cmp.version,
        learnerId: r.learnerId,
      });

      if (!sendResult.ok) {
        failedCount++;
        if (sendResult.isPermanentBounce) {
          await db
            .update(emailRecipients)
            .set({
              sendStatus: 'BOUNCED',
              lastError: sendResult.errorMessage || 'Permanent delivery failure',
              updatedAt: new Date(),
            })
            .where(eq(emailRecipients.id, r.id));
          await db
            .insert(suppressionList)
            .values({
              email: r.email.toLowerCase(),
              reason: 'HARD_BOUNCE',
              source: `CAMPAIGN:${campaignId}`,
              note: sendResult.errorMessage || 'Auto-suppressed on permanent bounce',
            })
            .onConflictDoNothing();
          await db.insert(emailLogs).values({
            campaignId,
            campaignVersion: cmp.version,
            recipientId: r.id,
            learnerId: r.learnerId,
            email: r.email,
            idempotencyKey: r.idempotencyKey,
            eventType: 'BOUNCED',
            errorCode: sendResult.errorCode || 'BOUNCE',
            errorMessage: sendResult.errorMessage || 'Permanent bounce',
          });
        } else {
          await db
            .update(emailRecipients)
            .set({
              sendStatus: 'FAILED',
              retryCount: r.retryCount + 1,
              lastError: sendResult.errorMessage || 'Temporary delivery failure',
              updatedAt: new Date(),
            })
            .where(eq(emailRecipients.id, r.id));
          await db.insert(emailLogs).values({
            campaignId,
            campaignVersion: cmp.version,
            recipientId: r.id,
            learnerId: r.learnerId,
            email: r.email,
            idempotencyKey: r.idempotencyKey,
            eventType: 'FAILED',
            errorCode: sendResult.errorCode || 'TEMP_ERROR',
            errorMessage: sendResult.errorMessage || 'Temporary error',
            retryCount: r.retryCount + 1,
          });
        }
        continue;
      }

      const msgId = sendResult.providerMessageId!;
      sentCount++;
      await db
        .update(emailRecipients)
        .set({
          sendStatus: 'SENT',
          providerMessageId: msgId,
          lastError: null,
          sentAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(emailRecipients.id, r.id));
      await db.insert(emailLogs).values({
        campaignId,
        campaignVersion: cmp.version,
        recipientId: r.id,
        learnerId: r.learnerId,
        email: r.email,
        idempotencyKey: r.idempotencyKey,
        eventType: 'SENT',
        providerMessageId: msgId,
        retryCount: r.retryCount,
      });
    }

    const nextStatus =
      failedCount === 0 ? 'SENT' : sentCount > 0 ? 'PARTIALLY_FAILED' : 'FAILED';

    const [updated] = await db
      .update(campaigns)
      .set({
        status: nextStatus,
        sentCount,
        failedCount,
        skippedCount,
        updatedAt: new Date(),
      })
      .where(eq(campaigns.campaignId, campaignId))
      .returning();

    await writeAudit(actor, 'SEND_CAMPAIGN_SANDBOX', 'CAMPAIGN', campaignId, { status: cmp.status }, {
      status: nextStatus,
      version: cmp.version,
      sentCount,
      failedCount,
      skippedCount,
    });

    res.json({ campaign: updated, sentCount, failedCount, skippedCount });
  } catch (error) {
    console.error('send campaign error:', error);
    res.status(500).json({ error: 'เกิดข้อผิดพลาดระหว่างดำเนินการส่งแคมเปญ' });
  }
});

// Retry ONLY failed recipients (Idempotency guarantees SENT recipients are NEVER re-sent!)
app.post('/api/campaigns/:id/retry', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const campaignId = req.params.id;
    const rows = await db.select().from(campaigns).where(eq(campaigns.campaignId, campaignId)).limit(1);
    if (!rows.length) {
      res.status(404).json({ error: 'ไม่พบแคมเปญนี้' });
      return;
    }
    const cmp = rows[0];
    if (!['PARTIALLY_FAILED', 'FAILED'].includes(cmp.status)) {
      res.status(400).json({ error: 'Retry ได้เฉพาะแคมเปญที่มีรายการส่งไม่สำเร็จเท่านั้น' });
      return;
    }

    const recipients = await db
      .select()
      .from(emailRecipients)
      .where(
        and(
          eq(emailRecipients.campaignId, campaignId),
          eq(emailRecipients.campaignVersion, cmp.version),
        ),
      );

    let sentCount = 0;
    let retriedSent = 0;
    let stillFailed = 0;
    let idempotentSkipped = 0;

    for (const r of recipients) {
      if (r.sendStatus === 'SENT') {
        sentCount++;
        idempotentSkipped++;
        await db.insert(emailLogs).values({
          campaignId,
          campaignVersion: cmp.version,
          recipientId: r.id,
          learnerId: r.learnerId,
          email: r.email,
          idempotencyKey: r.idempotencyKey,
          eventType: 'RETRY_SKIPPED_IDEMPOTENT',
          providerMessageId: r.providerMessageId,
          retryCount: r.retryCount,
          errorMessage: 'ป้องกันการส่งซ้ำด้วย Idempotency Key',
        });
        continue;
      }

      if (r.sendStatus === 'FAILED') {
        const courseRows = await db.select().from(courses).where(eq(courses.courseId, cmp.courseId)).limit(1);
        const course = courseRows[0];
        const vars = {
          learner_name: r.learnerName,
          learner_id: r.learnerId,
          course_name: course?.courseName ?? cmp.courseId,
          course_id: cmp.courseId,
          start_date: course?.startDate ?? '',
          end_date: course?.endDate ?? '',
          venue: course?.venue ?? '',
          contact_email: process.env.EMAIL_FROM || 'support@mailflow.edu',
        };
        const sendResult = await sendTransactionalEmail({
          to: r.email,
          subject: renderTemplateText(cmp.subjectSnapshot, vars),
          text: renderTemplateText(cmp.bodySnapshot, vars),
          idempotencyKey: r.idempotencyKey,
          campaignId,
          campaignVersion: cmp.version,
          learnerId: r.learnerId,
        });

        if (!sendResult.ok) {
          stillFailed++;
          await db
            .update(emailRecipients)
            .set({
              sendStatus: sendResult.isPermanentBounce ? 'BOUNCED' : 'FAILED',
              retryCount: r.retryCount + 1,
              lastError: sendResult.errorMessage || 'Retry failed',
              updatedAt: new Date(),
            })
            .where(eq(emailRecipients.id, r.id));
          await db.insert(emailLogs).values({
            campaignId,
            campaignVersion: cmp.version,
            recipientId: r.id,
            learnerId: r.learnerId,
            email: r.email,
            idempotencyKey: r.idempotencyKey,
            eventType: sendResult.isPermanentBounce ? 'BOUNCED' : 'FAILED',
            errorCode: sendResult.errorCode || 'RETRY_ERROR',
            errorMessage: sendResult.errorMessage || 'Retry failed',
            retryCount: r.retryCount + 1,
          });
          continue;
        }

        const msgId = sendResult.providerMessageId!;
        sentCount++;
        retriedSent++;
        await db
          .update(emailRecipients)
          .set({
            sendStatus: 'SENT',
            providerMessageId: msgId,
            retryCount: r.retryCount + 1,
            lastError: null,
            sentAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(emailRecipients.id, r.id));
        await db.insert(emailLogs).values({
          campaignId,
          campaignVersion: cmp.version,
          recipientId: r.id,
          learnerId: r.learnerId,
          email: r.email,
          idempotencyKey: r.idempotencyKey,
          eventType: 'SENT',
          providerMessageId: msgId,
          retryCount: r.retryCount + 1,
        });
      } else if (r.sendStatus === 'BOUNCED') {
        stillFailed++;
      }
    }

    const nextStatus = stillFailed === 0 ? 'SENT' : 'PARTIALLY_FAILED';
    const [updated] = await db
      .update(campaigns)
      .set({ status: nextStatus, sentCount, failedCount: stillFailed, updatedAt: new Date() })
      .where(eq(campaigns.campaignId, campaignId))
      .returning();

    await writeAudit(actor, 'RETRY_FAILED_RECIPIENTS', 'CAMPAIGN', campaignId, { status: cmp.status }, {
      status: nextStatus,
      retriedSent,
      idempotentSkipped,
      stillFailed,
    });

    res.json({ campaign: updated, retriedSent, idempotentSkipped, stillFailed });
  } catch (error) {
    console.error('retry campaign error:', error);
    res.status(500).json({ error: 'ไม่สามารถส่งซ้ำรายการที่ล้มเหลวได้' });
  }
});

// Cancel Campaign (stops unsent items only; sent items cannot be recalled)
app.post('/api/campaigns/:id/cancel', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const campaignId = req.params.id;
    const reason = String(req.body?.reason || 'ยกเลิกโดยผู้ดูแลระบบ').trim();

    const rows = await db.select().from(campaigns).where(eq(campaigns.campaignId, campaignId)).limit(1);
    if (!rows.length) {
      res.status(404).json({ error: 'ไม่พบแคมเปญนี้' });
      return;
    }
    const cmp = rows[0];
    if (cmp.status === 'SENT' || cmp.status === 'CANCELLED') {
      res.status(400).json({ error: 'ไม่สามารถยกเลิกแคมเปญที่ส่งครบแล้วหรือถูกยกเลิกไปแล้วได้' });
      return;
    }

    const unsent = await db
      .select()
      .from(emailRecipients)
      .where(
        and(
          eq(emailRecipients.campaignId, campaignId),
          eq(emailRecipients.campaignVersion, cmp.version),
          inArray(emailRecipients.sendStatus, ['PENDING', 'QUEUED', 'FAILED']),
        ),
      );

    for (const r of unsent) {
      await db
        .update(emailRecipients)
        .set({ sendStatus: 'CANCELLED', lastError: reason, updatedAt: new Date() })
        .where(eq(emailRecipients.id, r.id));
      await db.insert(emailLogs).values({
        campaignId,
        campaignVersion: cmp.version,
        recipientId: r.id,
        learnerId: r.learnerId,
        email: r.email,
        idempotencyKey: r.idempotencyKey,
        eventType: 'CANCELLED',
        errorMessage: reason,
      });
    }

    const [updated] = await db
      .update(campaigns)
      .set({ status: 'CANCELLED', updatedAt: new Date() })
      .where(eq(campaigns.campaignId, campaignId))
      .returning();

    await db.insert(approvalLogs).values({
      campaignId,
      campaignVersion: cmp.version,
      approverId: actor.uid,
      approverName: actor.name,
      approverRole: actor.role,
      decision: 'CANCELLED',
      reason: `${reason} (หยุดรายการที่ยังไม่ส่ง ${unsent.length} รายการ)`,
      recipientSnapshotCount: unsent.length,
    });

    await writeAudit(actor, 'CANCEL_CAMPAIGN', 'CAMPAIGN', campaignId, { status: cmp.status }, {
      status: 'CANCELLED',
      stoppedCount: unsent.length,
    });

    res.json({ campaign: updated, stoppedCount: unsent.length });
  } catch (error) {
    console.error('cancel campaign error:', error);
    res.status(500).json({ error: 'ไม่สามารถยกเลิกแคมเปญได้' });
  }
});

// Real Gemini AI Campaign Risk Review (Human-in-the-loop: suggests only, never approves!)
app.post('/api/ai/review-campaign', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const schema = z.object({
      campaignId: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'ระบุ campaignId ไม่ถูกต้อง' });
      return;
    }
    const rows = await db.select().from(campaigns).where(eq(campaigns.campaignId, parsed.data.campaignId)).limit(1);
    if (!rows.length) {
      res.status(404).json({ error: 'ไม่พบแคมเปญนี้' });
      return;
    }
    const cmp = rows[0];
    const usedVars = extractTemplateVariables(`${cmp.subjectSnapshot}\n${cmp.bodySnapshot}`);
    const unknownVariables = usedVars.filter(
      (v) => !(ALLOWED_TEMPLATE_VARIABLES as readonly string[]).includes(v),
    );

    const review = await reviewCampaignContentWithAI({
      name: cmp.name,
      objective: cmp.objective,
      subject: cmp.subjectSnapshot,
      body: cmp.bodySnapshot,
      recipientCount: cmp.recipientCount,
      unknownVariables,
    });

    const savedSummary = { ...review, analyzedAt: new Date().toISOString() };
    await db
      .update(campaigns)
      .set({ aiRiskSummary: savedSummary, updatedAt: new Date() })
      .where(eq(campaigns.campaignId, cmp.campaignId));

    await writeAudit(actor, 'AI_REVIEW_CAMPAIGN', 'CAMPAIGN', cmp.campaignId, null, {
      riskLevel: review.riskLevel,
      warningsCount: review.warnings.length,
    });

    res.json({ review: savedSummary, unknownVariables });
  } catch (error) {
    console.error('/api/ai/review-campaign error:', error);
    const msg = error instanceof Error ? error.message : 'ไม่สามารถเรียกใช้ AI ตรวจสอบเนื้อหาได้';
    res.status(502).json({ error: `AI Service Error: ${msg}` });
  }
});

// Inbound Emails Queue
app.get('/api/inbound', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (_req: AuthRequest, res) => {
  try {
    const [rows, courseRows] = await Promise.all([
      db.select().from(inboundEmails).orderBy(desc(inboundEmails.receivedAt)),
      db.select().from(courses),
    ]);
    const courseMap = new Map(courseRows.map((c) => [c.courseId, c.courseName]));
    res.json({
      emails: rows.map((e) => ({
        ...e,
        courseName: e.courseId ? courseMap.get(e.courseId) ?? e.courseId : 'ไม่ระบุหลักสูตร',
      })),
    });
  } catch (error) {
    console.error('/api/inbound error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดกล่องอีเมลขาเข้าได้' });
  }
});

// Simulate receiving a new inbound reply (for testing AI triage)
app.post('/api/inbound/simulate', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      senderName: z.string().min(1).max(120),
      senderEmail: z.string().email(),
      courseId: z.string().optional().nullable(),
      subject: z.string().min(2).max(200),
      body: z.string().min(5).max(5000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'กรุณากรอกข้อมูลอีเมลขาเข้าให้ครบถ้วน' });
      return;
    }

    const d = parsed.data;
    const learnerMatch = await db
      .select()
      .from(learners)
      .where(eq(learners.email, normalizeEmail(d.senderEmail)))
      .limit(1);

    const [created] = await db
      .insert(inboundEmails)
      .values({
        messageId: `inb-sim-${Date.now()}`,
        threadRef: `thr-sim-${Date.now()}`,
        senderName: d.senderName.trim(),
        senderEmail: normalizeEmail(d.senderEmail),
        learnerId: learnerMatch[0]?.learnerId ?? null,
        courseId: d.courseId || null,
        subject: d.subject.trim(),
        body: d.body.trim(),
        reviewStatus: 'NEW',
      })
      .returning();

    res.status(201).json({ email: created });
  } catch (error) {
    console.error('POST /api/inbound/simulate error:', error);
    res.status(500).json({ error: 'ไม่สามารถจำลองการรับอีเมลขาเข้าได้' });
  }
});

// Real Gemini AI Classification + Summary + Draft Reply (PII redacted + Prompt-Injection guarded)
app.post('/api/ai/classify-inbound', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const schema = z.object({ inboundId: z.number().int() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'ระบุ inboundId ไม่ถูกต้อง' });
      return;
    }

    const rows = await db.select().from(inboundEmails).where(eq(inboundEmails.id, parsed.data.inboundId)).limit(1);
    if (!rows.length) {
      res.status(404).json({ error: 'ไม่พบอีเมลขาเข้านี้' });
      return;
    }
    const email = rows[0];
    let courseName: string | undefined;
    if (email.courseId) {
      const c = await db.select().from(courses).where(eq(courses.courseId, email.courseId)).limit(1);
      courseName = c[0]?.courseName;
    }

    const { result, redactedCount } = await classifyInboundEmailWithAI({
      subject: email.subject,
      body: email.body,
      courseName,
    });

    const [updated] = await db
      .update(inboundEmails)
      .set({
        aiCategory: result.category,
        aiConfidence: result.confidence,
        aiSummary: result.summary,
        aiDraftReply: result.draftReply,
        aiRiskFlags: result.riskFlags,
        aiProcessedAt: new Date(),
        // NEVER auto-verify or auto-reply! Always stays AI_SUGGESTED for human review
        reviewStatus: email.reviewStatus === 'NEW' ? 'AI_SUGGESTED' : email.reviewStatus,
      })
      .where(eq(inboundEmails.id, email.id))
      .returning();

    await writeAudit(actor, 'AI_CLASSIFY_INBOUND', 'INBOUND_EMAIL', String(email.id), null, {
      aiCategory: result.category,
      aiConfidence: result.confidence,
      riskFlags: result.riskFlags,
      piiRedactedCount: redactedCount,
    });

    res.json({ email: updated, redactedCount });
  } catch (error) {
    console.error('/api/ai/classify-inbound error:', error);
    const msg = error instanceof Error ? error.message : 'ไม่สามารถเรียกใช้ AI จัดหมวดหมู่ได้';
    res.status(502).json({ error: `AI Service Error: ${msg}` });
  }
});

// Human Verification / Reply Recording for Inbound Email
app.post('/api/inbound/:id/verify', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'รหัสอีเมลไม่ถูกต้อง' });
      return;
    }
    const schema = z.object({
      verifiedCategory: z.enum(['INFO_REQUEST', 'RESCHEDULE', 'DATA_UPDATE', 'ENROLLMENT_ISSUE', 'OPT_OUT', 'OTHER']),
      staffReplyDraft: z.string().max(5000).optional().default(''),
      reviewStatus: z.enum(['VERIFIED', 'REPLIED', 'ESCALATED']),
      addToSuppression: z.boolean().optional().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'ข้อมูลการยืนยันไม่ถูกต้อง' });
      return;
    }

    const existing = await db.select().from(inboundEmails).where(eq(inboundEmails.id, id)).limit(1);
    if (!existing.length) {
      res.status(404).json({ error: 'ไม่พบอีเมลขาเข้านี้' });
      return;
    }

    const [updated] = await db
      .update(inboundEmails)
      .set({
        verifiedCategory: parsed.data.verifiedCategory,
        staffReplyDraft: parsed.data.staffReplyDraft,
        reviewStatus: parsed.data.reviewStatus,
        reviewedBy: actor.name,
        reviewedAt: new Date(),
      })
      .where(eq(inboundEmails.id, id))
      .returning();

    if (parsed.data.addToSuppression || parsed.data.verifiedCategory === 'OPT_OUT') {
      await db
        .insert(suppressionList)
        .values({
          email: existing[0].senderEmail.toLowerCase(),
          reason: 'OPT_OUT',
          source: `INBOUND:${id}`,
          note: `เจ้าหน้าที่ ${actor.name} ยืนยันคำขอยกเลิกรับอีเมล`,
        })
        .onConflictDoNothing();
    }

    await writeAudit(actor, 'VERIFY_INBOUND_EMAIL', 'INBOUND_EMAIL', String(id), { reviewStatus: existing[0].reviewStatus }, {
      verifiedCategory: parsed.data.verifiedCategory,
      reviewStatus: parsed.data.reviewStatus,
    });

    res.json({ email: updated });
  } catch (error) {
    console.error('/api/inbound/:id/verify error:', error);
    res.status(500).json({ error: 'ไม่สามารถบันทึกผลการตรวจสอบได้' });
  }
});

// Suppression List
app.get('/api/suppression', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (_req: AuthRequest, res) => {
  try {
    const rows = await db.select().from(suppressionList).orderBy(desc(suppressionList.createdAt));
    res.json({ items: rows });
  } catch (error) {
    console.error('/api/suppression error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดรายการระงับการส่งได้' });
  }
});

app.post('/api/suppression', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const schema = z.object({
      email: z.string().email(),
      reason: z.enum(['HARD_BOUNCE', 'OPT_OUT', 'SUSPENDED', 'POLICY_BLOCK']),
      note: z.string().max(300).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'กรุณาระบุอีเมลและเหตุผลให้ถูกต้อง' });
      return;
    }

    const email = normalizeEmail(parsed.data.email);
    const [created] = await db
      .insert(suppressionList)
      .values({ email, reason: parsed.data.reason, source: 'MANUAL', note: parsed.data.note.trim() })
      .onConflictDoUpdate({
        target: suppressionList.email,
        set: { reason: parsed.data.reason, note: parsed.data.note.trim() },
      })
      .returning();

    await writeAudit(actor, 'UPSERT_SUPPRESSION', 'SUPPRESSION_LIST', email, null, { reason: parsed.data.reason });
    res.status(201).json({ item: created });
  } catch (error) {
    console.error('POST /api/suppression error:', error);
    res.status(500).json({ error: 'ไม่สามารถเพิ่มรายการระงับการส่งได้' });
  }
});

// Logs (ApprovalLogs, EmailLogs, AuditLogs)
app.get('/api/logs', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (_req: AuthRequest, res) => {
  try {
    const [approvals, emails, audits] = await Promise.all([
      db.select().from(approvalLogs).orderBy(desc(approvalLogs.timestamp)).limit(150),
      db.select().from(emailLogs).orderBy(desc(emailLogs.timestamp)).limit(200),
      db.select().from(auditLogs).orderBy(desc(auditLogs.timestamp)).limit(200),
    ]);
    res.json({ approvalLogs: approvals, emailLogs: emails, auditLogs: audits });
  } catch (error) {
    console.error('/api/logs error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดประวัติการทำงานได้' });
  }
});

// Google Sheets One-Way Export (UTF-8 CSV with BOM for Thai compatibility + TSV clipboard)
app.get('/api/export/:table', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const table = req.params.table;
    let headers: string[] = [];
    let rows: unknown[][] = [];

    switch (table) {
      case 'campaigns': {
        const data = await db.select().from(campaigns).orderBy(desc(campaigns.updatedAt));
        headers = ['CampaignID', 'Name', 'CourseID', 'TemplateID', 'Status', 'Version', 'RecipientCount', 'SentCount', 'FailedCount', 'SkippedCount', 'CreatedBy', 'ApprovedBy', 'ApprovedAt'];
        rows = data.map((c) => [c.campaignId, c.name, c.courseId, c.templateId, c.status, c.version, c.recipientCount, c.sentCount, c.failedCount, c.skippedCount, c.createdByName, c.approvedByName || '', c.approvedAt?.toISOString() || '']);
        break;
      }
      case 'approval_logs': {
        const data = await db.select().from(approvalLogs).orderBy(desc(approvalLogs.timestamp));
        headers = ['ApprovalID', 'CampaignID', 'Version', 'ApproverID', 'ApproverName', 'Role', 'Decision', 'Reason', 'SnapshotCount', 'Timestamp'];
        rows = data.map((a) => [a.approvalId, a.campaignId, a.campaignVersion, a.approverId, a.approverName, a.approverRole, a.decision, a.reason, a.recipientSnapshotCount, a.timestamp.toISOString()]);
        break;
      }
      case 'email_recipients': {
        const data = await db.select().from(emailRecipients).orderBy(desc(emailRecipients.updatedAt));
        headers = ['ID', 'CampaignID', 'Version', 'LearnerID', 'Name', 'Email', 'IdempotencyKey', 'SendStatus', 'ProviderMessageID', 'RetryCount', 'LastError', 'SentAt'];
        rows = data.map((r) => [r.id, r.campaignId, r.campaignVersion, r.learnerId, r.learnerName, r.email, r.idempotencyKey, r.sendStatus, r.providerMessageId || '', r.retryCount, r.lastError || '', r.sentAt?.toISOString() || '']);
        break;
      }
      case 'email_logs': {
        const data = await db.select().from(emailLogs).orderBy(desc(emailLogs.timestamp));
        headers = ['LogID', 'CampaignID', 'Version', 'LearnerID', 'Email', 'IdempotencyKey', 'EventType', 'ProviderMessageID', 'ErrorCode', 'ErrorMessage', 'RetryCount', 'Timestamp'];
        rows = data.map((l) => [l.logId, l.campaignId, l.campaignVersion, l.learnerId, l.email, l.idempotencyKey, l.eventType, l.providerMessageId || '', l.errorCode || '', l.errorMessage || '', l.retryCount, l.timestamp.toISOString()]);
        break;
      }
      case 'learners': {
        const data = await db.select().from(learners).orderBy(learners.learnerId);
        headers = ['LearnerID', 'Name', 'Email', 'Phone', 'Status', 'Source', 'SyncedAt'];
        rows = data.map((l) => [l.learnerId, l.name, l.email, l.phone, l.status, l.source, l.syncedAt.toISOString()]);
        break;
      }
      case 'inbound_emails': {
        const data = await db.select().from(inboundEmails).orderBy(desc(inboundEmails.receivedAt));
        headers = ['ID', 'MessageID', 'SenderEmail', 'LearnerID', 'CourseID', 'Subject', 'AICategory', 'AIConfidence', 'AISummary', 'ReviewStatus', 'VerifiedCategory', 'ReviewedBy'];
        rows = data.map((e) => [e.id, e.messageId, e.senderEmail, e.learnerId || '', e.courseId || '', e.subject, e.aiCategory || '', e.aiConfidence ?? '', e.aiSummary || '', e.reviewStatus, e.verifiedCategory || '', e.reviewedBy || '']);
        break;
      }
      case 'suppression_list': {
        const data = await db.select().from(suppressionList).orderBy(desc(suppressionList.createdAt));
        headers = ['Email', 'Reason', 'Source', 'Note', 'CreatedAt'];
        rows = data.map((s) => [s.email, s.reason, s.source, s.note, s.createdAt.toISOString()]);
        break;
      }
      default:
        res.status(400).json({ error: 'ไม่พบตารางที่ต้องการส่งออก' });
        return;
    }

    const csv = '\uFEFF' + [headers.map(escapeCsvCell).join(','), ...rows.map((r) => r.map(escapeCsvCell).join(','))].join('\r\n');
    await writeAudit(actor, 'EXPORT_SHEET_CSV', 'EXPORT', table, null, { rowCount: rows.length });

    // Record last exported timestamp
    const existing = await db.select().from(systemSettings).where(eq(systemSettings.key, 'google_sheets_config')).limit(1);
    if (existing.length > 0) {
      await db
        .update(systemSettings)
        .set({
          value: { ...existing[0].value, lastExportedAt: new Date().toISOString(), lastExportedTable: table },
          updatedBy: actor.name,
          updatedAt: new Date(),
        })
        .where(eq(systemSettings.key, 'google_sheets_config'));
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${table}_${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(csv);
  } catch (error) {
    console.error('/api/export error:', error);
    res.status(500).json({ error: 'ไม่สามารถส่งออกไฟล์รายงานได้' });
  }
});

// User Management (Super Admin)
app.get('/api/users', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (_req: AuthRequest, res) => {
  try {
    const rows = await db
      .select({
        id: users.id,
        uid: users.uid,
        email: users.email,
        name: users.name,
        role: users.role,
        status: users.status,
        isSandboxPersona: users.isSandboxPersona,
        linkedLearnerId: users.linkedLearnerId,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(users.id);
    res.json({ users: rows });
  } catch (error) {
    console.error('/api/users error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดรายชื่อผู้ใช้งานได้' });
  }
});

app.patch('/api/users/:id/role', requireRoles(['SUPER_ADMIN']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const targetId = Number(req.params.id);
    const schema = z.object({ role: z.enum(['SUPER_ADMIN', 'ADMIN', 'STAFF', 'LEARNER']) });
    const parsed = schema.safeParse(req.body);
    if (!Number.isInteger(targetId) || !parsed.success) {
      res.status(400).json({ error: 'ข้อมูลไม่ถูกต้อง' });
      return;
    }

    const before = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
    if (!before.length) {
      res.status(404).json({ error: 'ไม่พบบัญชีผู้ใช้งานนี้' });
      return;
    }

    const [updated] = await db
      .update(users)
      .set({ role: parsed.data.role as UserRole, updatedAt: new Date() })
      .where(eq(users.id, targetId))
      .returning();

    await writeAudit(actor, 'UPDATE_USER_ROLE', 'USER', String(targetId), { role: before[0].role }, { role: parsed.data.role });
    res.json({ user: updated });
  } catch (error) {
    console.error('PATCH /api/users/:id/role error:', error);
    res.status(500).json({ error: 'ไม่สามารถเปลี่ยนสิทธิ์ผู้ใช้งานได้' });
  }
});

// Learner Self-View Portal (shows ONLY the learner's own data!)
app.get('/api/learner-portal', async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const targetLearnerId =
      actor.linkedLearnerId ||
      (actor.role === 'SUPER_ADMIN' || actor.role === 'ADMIN'
        ? (typeof req.query.learnerId === 'string' && req.query.learnerId.trim()) || 'LRN-1001'
        : null);

    if (!targetLearnerId) {
      res.json({ learner: null, enrollments: [], receivedEmails: [], sentQuestions: [] });
      return;
    }

    const [learnerRows, enrollRows, courseRows, recipientRows, campaignRows, inboundRows] =
      await Promise.all([
        db.select().from(learners).where(eq(learners.learnerId, targetLearnerId)).limit(1),
        db.select().from(enrollments).where(eq(enrollments.learnerId, targetLearnerId)),
        db.select().from(courses),
        db
          .select()
          .from(emailRecipients)
          .where(
            and(
              eq(emailRecipients.learnerId, targetLearnerId),
              eq(emailRecipients.sendStatus, 'SENT'),
            ),
          )
          .orderBy(desc(emailRecipients.sentAt)),
        db.select().from(campaigns),
        db
          .select()
          .from(inboundEmails)
          .where(eq(inboundEmails.learnerId, targetLearnerId))
          .orderBy(desc(inboundEmails.receivedAt)),
      ]);

    const courseMap = new Map(courseRows.map((c) => [c.courseId, c]));
    const campaignMap = new Map(campaignRows.map((c) => [c.campaignId, c]));

    res.json({
      learner: learnerRows[0] ?? null,
      enrollments: enrollRows.map((e) => ({
        ...e,
        courseName: courseMap.get(e.courseId)?.courseName ?? e.courseId,
        startDate: courseMap.get(e.courseId)?.startDate ?? '',
        endDate: courseMap.get(e.courseId)?.endDate ?? '',
        venue: courseMap.get(e.courseId)?.venue ?? '',
      })),
      receivedEmails: recipientRows.map((r) => {
        const cmp = campaignMap.get(r.campaignId);
        return {
          id: r.id,
          campaignId: r.campaignId,
          campaignName: cmp?.name ?? r.campaignId,
          subject: cmp?.subjectSnapshot ?? '',
          courseId: cmp?.courseId ?? '',
          sentAt: r.sentAt,
          providerMessageId: r.providerMessageId,
        };
      }),
      sentQuestions: inboundRows.map((q) => ({
        id: q.id,
        subject: q.subject,
        body: q.body,
        receivedAt: q.receivedAt,
        reviewStatus: q.reviewStatus,
        courseId: q.courseId,
      })),
    });
  } catch (error) {
    console.error('/api/learner-portal error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดข้อมูลพอร์ทัลผู้เรียนได้' });
  }
});

// Learner submits a question/reply from the portal
app.post('/api/learner-portal/ask', async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const schema = z.object({
      learnerId: z.string().min(3),
      courseId: z.string().optional().nullable(),
      subject: z.string().min(2).max(200),
      body: z.string().min(5).max(3000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'กรุณากรอกหัวข้อและรายละเอียดคำถามให้ครบถ้วน' });
      return;
    }

    const effectiveLearnerId = actor.linkedLearnerId || parsed.data.learnerId;
    if (actor.role === 'LEARNER' && actor.linkedLearnerId && effectiveLearnerId !== actor.linkedLearnerId) {
      res.status(403).json({ error: 'ผู้เรียนส่งคำถามได้เฉพาะในนามของตนเองเท่านั้น' });
      return;
    }

    const learnerRows = await db.select().from(learners).where(eq(learners.learnerId, effectiveLearnerId)).limit(1);
    if (!learnerRows.length) {
      res.status(404).json({ error: 'ไม่พบข้อมูลผู้เรียน' });
      return;
    }

    const [created] = await db
      .insert(inboundEmails)
      .values({
        messageId: `inb-lrn-${Date.now()}`,
        threadRef: `thr-${effectiveLearnerId}-${Date.now()}`,
        senderEmail: learnerRows[0].email,
        senderName: learnerRows[0].name,
        learnerId: learnerRows[0].learnerId,
        courseId: parsed.data.courseId || null,
        subject: parsed.data.subject.trim(),
        body: parsed.data.body.trim(),
        reviewStatus: 'NEW',
      })
      .returning();

    res.status(201).json({ question: created });
  } catch (error) {
    console.error('POST /api/learner-portal/ask error:', error);
    res.status(500).json({ error: 'ไม่สามารถส่งคำถามได้' });
  }
});

// Settings
app.get('/api/settings', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (_req: AuthRequest, res) => {
  try {
    const rows = await db.select().from(systemSettings);
    const map: Record<string, unknown> = {};
    for (const r of rows) map[r.key] = r.value;
    res.json({ settings: map });
  } catch (error) {
    console.error('/api/settings error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดการตั้งค่าได้' });
  }
});

const isProd = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT || 3000);

async function startServer() {
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
