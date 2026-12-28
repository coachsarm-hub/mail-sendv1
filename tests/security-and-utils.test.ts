import { describe, expect, it } from 'vitest';
import { redactPii } from '../src/lib/gemini-server.ts';
import { getMailerMode, sendTransactionalEmail } from '../src/lib/mailer.ts';
import {
  escapeCsvCell,
  extractTemplateVariables,
  renderTemplateText,
} from '../src/lib/shared-types.ts';

describe('PDPA PII Redaction', () => {
  it('redacts Thai national ID, email, and Thai phone number', () => {
    const input =
      'ผู้เรียนเลขบัตร 1-1004-00123-45-6 อีเมล somchai@example.com โทร 081-234-5678';
    const { redacted, redactedCount } = redactPii(input);

    expect(redactedCount).toBe(3);
    expect(redacted).toContain('[REDACTED_ID]');
    expect(redacted).toContain('[REDACTED_EMAIL]');
    expect(redacted).toContain('[REDACTED_PHONE]');
    expect(redacted).not.toContain('1-1004-00123-45-6');
    expect(redacted).not.toContain('somchai@example.com');
    expect(redacted).not.toContain('081-234-5678');
  });

  it('leaves non-PII text untouched', () => {
    const input = 'ขอเลื่อนวันอบรมหลักสูตร AI Productivity รุ่นที่ 5';
    const { redacted, redactedCount } = redactPii(input);
    expect(redactedCount).toBe(0);
    expect(redacted).toBe(input);
  });
});

describe('Template & CSV Helpers', () => {
  it('extracts unique template variables', () => {
    const vars = extractTemplateVariables(
      'สวัสดี {{learner_name}} ยินดีต้อนรับสู่ {{course_name}} ({{learner_name}})',
    );
    expect(vars).toEqual(['learner_name', 'course_name']);
  });

  it('renders known variables and preserves unknown placeholders', () => {
    const output = renderTemplateText('เรียน {{learner_name}} ที่ {{venue}} ({{unknown_var}})', {
      learner_name: 'กมลชนก',
      venue: 'ห้องประชุมใหญ่',
    });
    expect(output).toBe('เรียน กมลชนก ที่ ห้องประชุมใหญ่ ({{unknown_var}})');
  });

  it('escapes CSV cells with commas, quotes, and newlines', () => {
    expect(escapeCsvCell('simple')).toBe('simple');
    expect(escapeCsvCell('a,b')).toBe('"a,b"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
  });
});

describe('Mailer Adapter (Sandbox fallback)', () => {
  it('defaults to SANDBOX mode when RESEND_API_KEY is unset', async () => {
    const prev = process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_KEY;

    expect(getMailerMode()).toBe('SANDBOX');
    const result = await sendTransactionalEmail({
      to: 'learner@example.com',
      subject: 'Test Subject',
      text: 'Test Body',
      idempotencyKey: 'CMP-1:LRN-1:v1',
      campaignId: 'CMP-1',
      campaignVersion: 1,
      learnerId: 'LRN-1',
    });

    expect(result.ok).toBe(true);
    expect(result.providerMessageId).toMatch(/^sim-CMP-1-v1-LRN-1-/);

    if (prev !== undefined) process.env.RESEND_API_KEY = prev;
  });
});
