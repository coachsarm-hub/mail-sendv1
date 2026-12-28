import { Router } from 'express';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  approvalLogs,
  auditLogs,
  campaigns,
  courses,
  emailLogs,
  emailRecipients,
  inboundEmails,
  learners,
  suppressionList,
  systemSettings,
  users,
} from '../db/schema.ts';
import { escapeCsvCell, type UserRole } from '../lib/shared-types.ts';
import { isValidEmail, normalizeEmail, writeAudit } from '../lib/server-utils.ts';
import { requireRoles, type AuthRequest } from '../middleware/auth.ts';
const router = Router();

router.get('/suppression', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (_req: AuthRequest, res) => {
  try {
    const rows = await db.select().from(suppressionList).orderBy(desc(suppressionList.createdAt));
    res.json({ items: rows });
  } catch (error) {
    console.error('/api/suppression error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดรายการระงับการส่งได้' });
  }
});

router.post('/suppression', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (req: AuthRequest, res) => {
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
router.get('/logs', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (_req: AuthRequest, res) => {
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
router.get('/export/:table', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (req: AuthRequest, res) => {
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
router.get('/users', requireRoles(['SUPER_ADMIN', 'ADMIN']), async (_req: AuthRequest, res) => {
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

router.patch('/users/:id/role', requireRoles(['SUPER_ADMIN']), async (req: AuthRequest, res) => {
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

export default router;
