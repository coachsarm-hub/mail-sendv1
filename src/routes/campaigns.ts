import { Router } from 'express';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  approvalLogs,
  campaigns,
  courses,
  emailLogs,
  emailRecipients,
  emailTemplates,
  enrollments,
  learners,
  suppressionList,
} from '../db/schema.ts';
import { renderTemplateText } from '../lib/shared-types.ts';
import { sendTransactionalEmail } from '../lib/mailer.ts';
import { normalizeEmail, writeAudit } from '../lib/server-utils.ts';
import { requireRoles, type AuthRequest } from '../middleware/auth.ts';
const router = Router();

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
router.post('/campaigns/preview-recipients', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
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
router.get('/campaigns', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (_req: AuthRequest, res) => {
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
router.get('/campaigns/:id', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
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
router.post('/campaigns', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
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
router.put('/campaigns/:id', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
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
router.post('/campaigns/:id/submit', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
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
router.post('/campaigns/:id/approve', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (req: AuthRequest, res) => {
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
router.post('/campaigns/:id/reject', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (req: AuthRequest, res) => {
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

async function deliverCampaignRecipient(params: {
  campaignId: string;
  campaignVersion: number;
  courseId: string;
  subjectSnapshot: string;
  bodySnapshot: string;
  course: {
    courseName: string;
    startDate: string;
    endDate: string;
    venue: string;
  } | null;
  recipient: typeof emailRecipients.$inferSelect;
  incrementRetryOnSuccess: boolean;
}): Promise<{ ok: boolean }> {
  const { campaignId, campaignVersion, courseId, course, recipient: r, incrementRetryOnSuccess } = params;
  const vars = {
    learner_name: r.learnerName,
    learner_id: r.learnerId,
    course_name: course?.courseName ?? courseId,
    course_id: courseId,
    start_date: course?.startDate ?? '',
    end_date: course?.endDate ?? '',
    venue: course?.venue ?? '',
    contact_email: process.env.EMAIL_FROM || 'support@mailflow.edu',
  };

  const sendResult = await sendTransactionalEmail({
    to: r.email,
    subject: renderTemplateText(params.subjectSnapshot, vars),
    text: renderTemplateText(params.bodySnapshot, vars),
    idempotencyKey: r.idempotencyKey,
    campaignId,
    campaignVersion,
    learnerId: r.learnerId,
  });

  if (!sendResult.ok) {
    const isBounce = Boolean(sendResult.isPermanentBounce);
    await db
      .update(emailRecipients)
      .set({
        sendStatus: isBounce ? 'BOUNCED' : 'FAILED',
        retryCount: isBounce ? r.retryCount : r.retryCount + 1,
        lastError: sendResult.errorMessage || 'Delivery failure',
        updatedAt: new Date(),
      })
      .where(eq(emailRecipients.id, r.id));

    if (isBounce) {
      await db
        .insert(suppressionList)
        .values({
          email: r.email.toLowerCase(),
          reason: 'HARD_BOUNCE',
          source: `CAMPAIGN:${campaignId}`,
          note: sendResult.errorMessage || 'Auto-suppressed on permanent bounce',
        })
        .onConflictDoNothing();
    }

    await db.insert(emailLogs).values({
      campaignId,
      campaignVersion,
      recipientId: r.id,
      learnerId: r.learnerId,
      email: r.email,
      idempotencyKey: r.idempotencyKey,
      eventType: isBounce ? 'BOUNCED' : 'FAILED',
      errorCode: sendResult.errorCode || (isBounce ? 'BOUNCE' : 'TEMP_ERROR'),
      errorMessage: sendResult.errorMessage || 'Delivery failure',
      retryCount: isBounce ? r.retryCount : r.retryCount + 1,
    });
    return { ok: false };
  }

  const msgId = sendResult.providerMessageId!;
  const nextRetryCount = incrementRetryOnSuccess ? r.retryCount + 1 : r.retryCount;
  await db
    .update(emailRecipients)
    .set({
      sendStatus: 'SENT',
      providerMessageId: msgId,
      retryCount: nextRetryCount,
      lastError: null,
      sentAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(emailRecipients.id, r.id));

  await db.insert(emailLogs).values({
    campaignId,
    campaignVersion,
    recipientId: r.id,
    learnerId: r.learnerId,
    email: r.email,
    idempotencyKey: r.idempotencyKey,
    eventType: 'SENT',
    providerMessageId: msgId,
    retryCount: nextRetryCount,
  });

  return { ok: true };
}

// Sandboxed Send Execution (enforces APPROVED status + Idempotency Key + SuppressionList check!)
router.post('/campaigns/:id/send', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (req: AuthRequest, res) => {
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

    const courseRows = await db.select().from(courses).where(eq(courses.courseId, cmp.courseId)).limit(1);
    const course = courseRows[0] ?? null;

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

      const delivered = await deliverCampaignRecipient({
        campaignId,
        campaignVersion: cmp.version,
        courseId: cmp.courseId,
        subjectSnapshot: cmp.subjectSnapshot,
        bodySnapshot: cmp.bodySnapshot,
        course,
        recipient: r,
        incrementRetryOnSuccess: false,
      });
      if (delivered.ok) {
        sentCount++;
      } else {
        failedCount++;
      }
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
router.post('/campaigns/:id/retry', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (req: AuthRequest, res) => {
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

    const courseRows = await db.select().from(courses).where(eq(courses.courseId, cmp.courseId)).limit(1);
    const course = courseRows[0] ?? null;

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
        const delivered = await deliverCampaignRecipient({
          campaignId,
          campaignVersion: cmp.version,
          courseId: cmp.courseId,
          subjectSnapshot: cmp.subjectSnapshot,
          bodySnapshot: cmp.bodySnapshot,
          course,
          recipient: r,
          incrementRetryOnSuccess: true,
        });
        if (!delivered.ok) {
          stillFailed++;
          continue;
        }
        sentCount++;
        retriedSent++;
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
router.post('/campaigns/:id/cancel', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (req: AuthRequest, res) => {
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

export default router;
