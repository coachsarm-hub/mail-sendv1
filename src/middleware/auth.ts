import type { Request, Response, NextFunction } from 'express';
import { eq, sql } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import { users } from '../db/schema.ts';
import type { UserRole } from '../lib/shared-types.ts';

export interface EffectiveActor {
  realUserId: number;
  realUid: string;
  realRole: UserRole;
  userId: number;
  uid: string;
  email: string;
  name: string;
  role: UserRole;
  linkedLearnerId: string | null;
  isImpersonating: boolean;
}

export interface AuthRequest extends Request {
  actor?: EffectiveActor;
}

export async function syncAndResolveActor(
  uid: string,
  email: string,
  displayName?: string,
): Promise<EffectiveActor> {
  try {
    // Check if user already exists
    const existingRows = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    let realUser = existingRows[0];

    if (!realUser) {
      // First real (non-sandbox) user becomes SUPER_ADMIN automatically so testers can manage & verify everything
      const countRes = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(users)
        .where(eq(users.isSandboxPersona, false));
      const isFirstUser = (countRes[0]?.count ?? 0) === 0;
      const initialRole: UserRole = isFirstUser ? 'SUPER_ADMIN' : 'STAFF';

      const inserted = await db
        .insert(users)
        .values({
          uid,
          email: email.toLowerCase().trim(),
          name: displayName?.trim() || email.split('@')[0] || 'ผู้ใช้งาน',
          role: initialRole,
          status: 'ACTIVE',
          isSandboxPersona: false,
        })
        .onConflictDoUpdate({
          target: users.uid,
          set: {
            email: email.toLowerCase().trim(),
            updatedAt: new Date(),
          },
        })
        .returning();
      realUser = inserted[0];
    }

    const realRole = (realUser.role as UserRole) || 'STAFF';

    // Only real SUPER_ADMIN may switch into a sandbox test persona (persisted in DB)
    if (realRole === 'SUPER_ADMIN' && realUser.activePersonaId) {
      const personaRows = await db
        .select()
        .from(users)
        .where(eq(users.id, realUser.activePersonaId))
        .limit(1);
      const persona = personaRows[0];
      if (persona && persona.status === 'ACTIVE') {
        return {
          realUserId: realUser.id,
          realUid: realUser.uid,
          realRole,
          userId: persona.id,
          uid: persona.uid,
          email: persona.email,
          name: persona.name,
          role: persona.role as UserRole,
          linkedLearnerId: persona.linkedLearnerId,
          isImpersonating: persona.id !== realUser.id,
        };
      }
    }

    return {
      realUserId: realUser.id,
      realUid: realUser.uid,
      realRole,
      userId: realUser.id,
      uid: realUser.uid,
      email: realUser.email,
      name: realUser.name,
      role: realRole,
      linkedLearnerId: realUser.linkedLearnerId,
      isImpersonating: false,
    };
  } catch (error) {
    console.error('Database actor resolution failed:', error);
    throw new Error('ไม่สามารถตรวจสอบสิทธิ์ผู้ใช้งานได้ กรุณาลองใหม่อีกครั้ง', { cause: error });
  }
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อนใช้งาน (Missing token)' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อนใช้งาน (Empty token)' });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    const actor = await syncAndResolveActor(
      decoded.uid,
      decoded.email || `${decoded.uid}@example.local`,
      typeof decoded.name === 'string' ? decoded.name : undefined,
    );
    req.actor = actor;
    next();
  } catch (error) {
    console.error('Auth verification error:', error);
    res.status(401).json({ error: 'เซสชันหมดอายุหรือไม่ถูกต้อง กรุณาเข้าสู่ระบบใหม่' });
  }
};

export function requireRoles(allowed: UserRole[]) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    const role = req.actor?.role;
    if (!role || !allowed.includes(role)) {
      res.status(403).json({
        error: `สิทธิ์ปัจจุบัน (${role || 'UNKNOWN'}) ไม่มีสิทธิ์ดำเนินการนี้`,
      });
      return;
    }
    next();
  };
}
