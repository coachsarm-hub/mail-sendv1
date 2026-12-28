import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { campaigns, courses, emailRecipients, enrollments, inboundEmails, learners } from '../db/schema.ts';
import { type AuthRequest } from '../middleware/auth.ts';
import { createRateLimiter } from '../middleware/rate-limit.ts';

const portalAskRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 15,
  keyPrefix: 'portal-ask',
  message: 'ส่งคำถามถี่เกินไป กรุณารอสักครู่แล้วลองใหม่อีกครั้ง',
});
const router = Router();

router.get('/learner-portal', async (req: AuthRequest, res) => {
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
router.post('/learner-portal/ask', portalAskRateLimiter, async (req: AuthRequest, res) => {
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


export default router;
