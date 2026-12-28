import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { emailLogs, emailRecipients, suppressionList } from '../db/schema.ts';
import { normalizeEmail } from '../lib/server-utils.ts';
import { createRateLimiter } from '../middleware/rate-limit.ts';

const webhookRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 60,
  keyPrefix: 'webhook',
});
const router = Router();

router.post('/webhooks/email-events', webhookRateLimiter, async (req, res) => {
  try {
    const expectedSecret = process.env.EMAIL_WEBHOOK_SECRET?.trim();
    if (process.env.NODE_ENV === 'production' && !expectedSecret) {
      res.status(503).json({ error: 'EMAIL_WEBHOOK_SECRET is not configured in production' });
      return;
    }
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

export default router;
