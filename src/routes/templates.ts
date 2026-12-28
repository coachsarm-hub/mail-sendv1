import { Router } from 'express';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { emailTemplates } from '../db/schema.ts';
import { ALLOWED_TEMPLATE_VARIABLES, extractTemplateVariables } from '../lib/shared-types.ts';
import { writeAudit } from '../lib/server-utils.ts';
import { requireRoles, type AuthRequest } from '../middleware/auth.ts';
const router = Router();

router.get('/templates', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (_req: AuthRequest, res) => {
  try {
    const rows = await db.select().from(emailTemplates).orderBy(desc(emailTemplates.updatedAt));
    res.json({ templates: rows });
  } catch (error) {
    console.error('/api/templates error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดแม่แบบอีเมลได้' });
  }
});

router.post('/templates', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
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

export default router;
