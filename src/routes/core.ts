import { Router } from 'express';
import { desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  approvalLogs,
  campaigns,
  courses,
  emailRecipients,
  inboundEmails,
  learners,
  suppressionList,
  systemSettings,
  users,
} from '../db/schema.ts';
import { ensureSandboxSeedData } from '../db/seed.ts';
import { cacheGetJson, cacheSetJson } from '../lib/redis.ts';
import { DASHBOARD_CACHE_KEY } from '../lib/server-utils.ts';
import { requireRoles, type AuthRequest } from '../middleware/auth.ts';
const router = Router();

router.get('/me', async (req: AuthRequest, res) => {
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
router.post('/me/switch-persona', async (req: AuthRequest, res) => {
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
router.get('/dashboard', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (_req: AuthRequest, res) => {
  try {
    const cached = await cacheGetJson<Record<string, unknown>>(DASHBOARD_CACHE_KEY);
    if (cached) {
      res.setHeader('X-Cache', 'HIT');
      res.json(cached);
      return;
    }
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

    const payload = {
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
    };

    await cacheSetJson(DASHBOARD_CACHE_KEY, payload, 15);
    res.setHeader('X-Cache', 'MISS');
    res.json(payload);
  } catch (error) {
    console.error('/api/dashboard error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดข้อมูลภาพรวมได้' });
  }
});

// Courses + Learners + Enrollments

// Settings
router.get('/settings', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (_req: AuthRequest, res) => {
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


export default router;
