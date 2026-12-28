import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { campaigns, courses, inboundEmails } from '../db/schema.ts';
import { classifyInboundEmailWithAI, reviewCampaignContentWithAI } from '../lib/gemini-server.ts';
import { ALLOWED_TEMPLATE_VARIABLES, extractTemplateVariables } from '../lib/shared-types.ts';
import { writeAudit } from '../lib/server-utils.ts';
import { requireRoles, type AuthRequest } from '../middleware/auth.ts';
import { createRateLimiter } from '../middleware/rate-limit.ts';

const aiRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 20,
  keyPrefix: 'ai',
  message: 'เรียกใช้งาน AI ถี่เกินไป (จำกัด 20 ครั้ง/นาที) กรุณารอสักครู่',
});
const router = Router();

router.post('/ai/review-campaign', aiRateLimiter, requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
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

router.post('/ai/classify-inbound', aiRateLimiter, requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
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

export default router;
