import { Router } from 'express';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { courses, inboundEmails, learners, suppressionList } from '../db/schema.ts';
import { normalizeEmail, writeAudit } from '../lib/server-utils.ts';
import { requireRoles, type AuthRequest } from '../middleware/auth.ts';
const router = Router();

router.get('/inbound', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (_req: AuthRequest, res) => {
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
router.post('/inbound/simulate', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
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

router.post('/inbound/:id/verify', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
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

export default router;
