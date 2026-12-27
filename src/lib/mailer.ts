export type MailerMode = 'RESEND' | 'SANDBOX';

export interface SendEmailInput {
  to: string;
  subject: string;
  text: string;
  idempotencyKey: string;
  campaignId: string;
  campaignVersion: number;
  learnerId: string;
}

export interface SendEmailResult {
  ok: boolean;
  providerMessageId?: string;
  errorCode?: string;
  errorMessage?: string;
  isPermanentBounce?: boolean;
}

export function getMailerMode(): MailerMode {
  const key = process.env.RESEND_API_KEY?.trim();
  if (key && key !== 'MY_RESEND_API_KEY') {
    return 'RESEND';
  }
  return 'SANDBOX';
}

export function getFromAddress(): string {
  return process.env.EMAIL_FROM?.trim() || 'MailFlow EDU <onboarding@resend.dev>';
}

/**
 * Sends a single transactional email via Resend API when RESEND_API_KEY is configured,
 * or simulates delivery in SANDBOX mode when no provider key is present.
 */
export async function sendTransactionalEmail(input: SendEmailInput): Promise<SendEmailResult> {
  const mode = getMailerMode();

  if (mode === 'SANDBOX') {
    const msgId = `sim-${input.campaignId}-v${input.campaignVersion}-${input.learnerId}-${Date.now().toString().slice(-4)}`;
    return { ok: true, providerMessageId: msgId };
  }

  const apiKey = process.env.RESEND_API_KEY!.trim();
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': input.idempotencyKey,
      },
      body: JSON.stringify({
        from: getFromAddress(),
        to: [input.to],
        subject: input.subject,
        text: input.text,
        tags: [
          { name: 'campaign_id', value: input.campaignId },
          { name: 'learner_id', value: input.learnerId },
        ],
      }),
    });

    const data = (await response.json().catch(() => ({}))) as { id?: string; message?: string; name?: string };
    if (!response.ok) {
      const isPermanent = response.status === 400 || response.status === 422;
      return {
        ok: false,
        errorCode: `RESEND_${response.status}`,
        errorMessage: data.message || `Resend API error (${response.status})`,
        isPermanentBounce: isPermanent,
      };
    }

    return {
      ok: true,
      providerMessageId: data.id || `resend-${Date.now()}`,
    };
  } catch (err) {
    return {
      ok: false,
      errorCode: 'NETWORK_ERROR',
      errorMessage: err instanceof Error ? err.message : 'Network error calling email provider',
      isPermanentBounce: false,
    };
  }
}
