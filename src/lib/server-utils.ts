import { db } from '../db/index.ts';
import { auditLogs } from '../db/schema.ts';
import type { EffectiveActor } from '../middleware/auth.ts';
import { cacheDel } from './redis.ts';

export const DASHBOARD_CACHE_KEY = 'dashboard:summary';

export async function writeAudit(
  actor: EffectiveActor,
  action: string,
  entityType: string,
  entityId: string,
  beforeValue: Record<string, unknown> | null,
  afterValue: Record<string, unknown> | null,
  source = 'WEB_APP',
) {
  await db.insert(auditLogs).values({
    actorId: actor.uid,
    actorName: actor.name,
    actorRole: actor.role,
    action,
    entityType,
    entityId,
    beforeValue,
    afterValue,
    source,
  });
  void cacheDel(DASHBOARD_CACHE_KEY);
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}
