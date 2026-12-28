import { Router } from 'express';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { courses, enrollments, learners, suppressionList } from '../db/schema.ts';
import { isValidEmail, normalizeEmail, writeAudit } from '../lib/server-utils.ts';
import { requireRoles, type AuthRequest } from '../middleware/auth.ts';
const router = Router();

router.get('/courses', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (_req: AuthRequest, res) => {
  try {
    const courseRows = await db.select().from(courses).orderBy(courses.courseId);
    const enrollRows = await db.select().from(enrollments);
    const enriched = courseRows.map((c) => {
      const ce = enrollRows.filter((e) => e.courseId === c.courseId);
      return {
        ...c,
        confirmedCount: ce.filter((e) => e.enrollmentStatus === 'CONFIRMED').length,
        pendingCount: ce.filter((e) => e.enrollmentStatus === 'PENDING').length,
        completedCount: ce.filter((e) => e.enrollmentStatus === 'COMPLETED').length,
        cancelledCount: ce.filter((e) => e.enrollmentStatus === 'CANCELLED').length,
        totalEnrollments: ce.length,
      };
    });
    res.json({ courses: enriched });
  } catch (error) {
    console.error('/api/courses error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดข้อมูลหลักสูตรได้' });
  }
});

router.get('/learners', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
  try {
    const courseId = typeof req.query.courseId === 'string' ? req.query.courseId.trim() : '';
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';

    const [learnerRows, enrollRows, suppressRows, courseRows] = await Promise.all([
      db.select().from(learners).orderBy(learners.learnerId),
      db.select().from(enrollments),
      db.select().from(suppressionList),
      db.select().from(courses),
    ]);

    const suppressMap = new Map(suppressRows.map((s) => [s.email.toLowerCase(), s]));
    const courseMap = new Map(courseRows.map((c) => [c.courseId, c.courseName]));

    const result = learnerRows
      .map((l) => {
        const lEnrolls = enrollRows
          .filter((e) => e.learnerId === l.learnerId)
          .map((e) => ({
            ...e,
            courseName: courseMap.get(e.courseId) || e.courseId,
          }));
        const suppression = suppressMap.get(l.email.toLowerCase()) || null;
        return {
          ...l,
          enrollments: lEnrolls,
          suppressed: Boolean(suppression),
          suppressionReason: suppression?.reason ?? null,
        };
      })
      .filter((l) => {
        if (!courseId && !statusFilter) return true;
        return l.enrollments.some((e) => {
          const matchCourse = !courseId || e.courseId === courseId;
          const matchStatus = !statusFilter || e.enrollmentStatus === statusFilter;
          return matchCourse && matchStatus;
        });
      });

    res.json({ learners: result });
  } catch (error) {
    console.error('/api/learners error:', error);
    res.status(500).json({ error: 'ไม่สามารถโหลดข้อมูลผู้เรียนได้' });
  }
});

// Simulate pulling & validating a batch from upstream Admin Platform API (with Reconciliation & Exception Report)
router.post('/learners/sync-platform', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const incomingBatch = [
      { learnerId: 'LRN-1013', name: '  จิรวัฒน์ ศิลปากร  ', email: '  Jirawat.S@Example.com ', phone: '086-112-3344', courseId: 'CRS-2026-01', enrollmentStatus: 'CONFIRMED' },
      { learnerId: 'LRN-1014', name: 'นฤมล พัฒนาการ', email: 'naruemon.bad-email', phone: '089-998-7766', courseId: 'CRS-2026-01', enrollmentStatus: 'CONFIRMED' },
      { learnerId: 'LRN-1015', name: 'กิตติศักดิ์ ซ้ำอีเมล', email: 'kamonchanok.l@example.com', phone: '082-000-1111', courseId: 'CRS-2026-01', enrollmentStatus: 'CONFIRMED' },
      { learnerId: 'LRN-1016', name: 'วิไลพร รุ่งเรือง', email: 'wilaiporn.r@example.com', phone: '095-443-2211', courseId: 'CRS-9999-XX', enrollmentStatus: 'CONFIRMED' },
      { learnerId: 'LRN-1017', name: 'อัครเดช ใจดี', email: 'akkaradet.j@example.com', phone: '081-556-7788', courseId: 'CRS-2026-02', enrollmentStatus: 'CONFIRMED' },
    ];

    const existingLearners = await db.select().from(learners);
    const existingCourses = await db.select().from(courses);
    const courseSet = new Set(existingCourses.map((c) => c.courseId));
    const existingEmailOwner = new Map(existingLearners.map((l) => [l.email.toLowerCase(), l.learnerId]));

    const report: Array<{
      learnerId: string;
      name: string;
      rawEmail: string;
      normalizedEmail: string;
      courseId: string;
      outcome: 'IMPORTED' | 'CLEANED_AND_IMPORTED' | 'REJECTED';
      reason: string;
    }> = [];

    let imported = 0;
    let rejected = 0;

    for (const row of incomingBatch) {
      const cleanName = row.name.trim();
      const normalizedEmail = normalizeEmail(row.email);
      const wasNormalized = cleanName !== row.name || normalizedEmail !== row.email;

      if (!isValidEmail(normalizedEmail)) {
        rejected++;
        report.push({
          learnerId: row.learnerId,
          name: cleanName,
          rawEmail: row.email,
          normalizedEmail,
          courseId: row.courseId,
          outcome: 'REJECTED',
          reason: 'รูปแบบอีเมลไม่ถูกต้อง',
        });
        continue;
      }

      if (!courseSet.has(row.courseId)) {
        rejected++;
        report.push({
          learnerId: row.learnerId,
          name: cleanName,
          rawEmail: row.email,
          normalizedEmail,
          courseId: row.courseId,
          outcome: 'REJECTED',
          reason: `ไม่พบรหัสหลักสูตร ${row.courseId} ในระบบ`,
        });
        continue;
      }

      const owner = existingEmailOwner.get(normalizedEmail);
      if (owner && owner !== row.learnerId) {
        rejected++;
        report.push({
          learnerId: row.learnerId,
          name: cleanName,
          rawEmail: row.email,
          normalizedEmail,
          courseId: row.courseId,
          outcome: 'REJECTED',
          reason: `อีเมลซ้ำกับผู้เรียนรหัส ${owner}`,
        });
        continue;
      }

      await db
        .insert(learners)
        .values({
          learnerId: row.learnerId,
          name: cleanName,
          email: normalizedEmail,
          phone: row.phone.trim(),
          status: 'ACTIVE',
          source: 'ADMIN_PLATFORM_API',
          syncedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: learners.learnerId,
          set: {
            name: cleanName,
            email: normalizedEmail,
            phone: row.phone.trim(),
            syncedAt: new Date(),
          },
        });

      await db
        .insert(enrollments)
        .values({
          enrollmentId: `ENR-${row.learnerId}-${row.courseId}`,
          learnerId: row.learnerId,
          courseId: row.courseId,
          enrollmentStatus: row.enrollmentStatus,
        })
        .onConflictDoNothing();

      existingEmailOwner.set(normalizedEmail, row.learnerId);
      imported++;
      report.push({
        learnerId: row.learnerId,
        name: cleanName,
        rawEmail: row.email,
        normalizedEmail,
        courseId: row.courseId,
        outcome: wasNormalized ? 'CLEANED_AND_IMPORTED' : 'IMPORTED',
        reason: wasNormalized
          ? 'ปรับแก้ช่องว่าง/ตัวพิมพ์เล็กอัตโนมัติก่อนนำเข้า'
          : 'ข้อมูลครบถ้วน นำเข้าสำเร็จ',
      });
    }

    await writeAudit(
      actor,
      'SYNC_PLATFORM_LEARNERS',
      'LEARNER_BATCH',
      `SYNC-${Date.now()}`,
      null,
      { total: incomingBatch.length, imported, rejected },
      'ADMIN_PLATFORM_API',
    );

    res.json({
      total: incomingBatch.length,
      imported,
      rejected,
      report,
    });
  } catch (error) {
    console.error('/api/learners/sync-platform error:', error);
    res.status(500).json({ error: 'เกิดข้อผิดพลาดระหว่างซิงก์ข้อมูลจากแพลตฟอร์มต้นทาง' });
  }
});

// Add a single learner manually (for quick testing)
router.post('/learners', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), async (req: AuthRequest, res) => {
  try {
    const actor = req.actor!;
    const schema = z.object({
      learnerId: z.string().min(3).max(40),
      name: z.string().min(1).max(120),
      email: z.string().email(),
      phone: z.string().max(40).optional().default(''),
      courseId: z.string().min(3),
      enrollmentStatus: z.enum(['CONFIRMED', 'PENDING', 'COMPLETED', 'CANCELLED']).default('CONFIRMED'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'กรุณากรอกข้อมูลผู้เรียนและอีเมลให้ถูกต้อง' });
      return;
    }

    const { learnerId, name, email, phone, courseId, enrollmentStatus } = parsed.data;
    const cleanEmail = normalizeEmail(email);
    const courseCheck = await db.select().from(courses).where(eq(courses.courseId, courseId)).limit(1);
    if (!courseCheck.length) {
      res.status(400).json({ error: 'ไม่พบหลักสูตรที่เลือก' });
      return;
    }

    await db
      .insert(learners)
      .values({
        learnerId: learnerId.trim().toUpperCase(),
        name: name.trim(),
        email: cleanEmail,
        phone: phone.trim(),
        status: 'ACTIVE',
        source: 'MANUAL_ENTRY',
      })
      .onConflictDoUpdate({
        target: learners.learnerId,
        set: { name: name.trim(), email: cleanEmail, phone: phone.trim(), syncedAt: new Date() },
      });

    await db
      .insert(enrollments)
      .values({
        enrollmentId: `ENR-${learnerId.trim().toUpperCase()}-${courseId}`,
        learnerId: learnerId.trim().toUpperCase(),
        courseId,
        enrollmentStatus,
      })
      .onConflictDoUpdate({
        target: [enrollments.learnerId, enrollments.courseId],
        set: { enrollmentStatus, updatedAt: new Date() },
      });

    await writeAudit(actor, 'UPSERT_LEARNER', 'LEARNER', learnerId.trim().toUpperCase(), null, {
      name: name.trim(),
      email: cleanEmail,
      courseId,
      enrollmentStatus,
    });

    res.status(201).json({ ok: true });
  } catch (error) {
    console.error('POST /api/learners error:', error);
    res.status(500).json({ error: 'ไม่สามารถบันทึกข้อมูลผู้เรียนได้' });
  }
});

// Email Templates

export default router;
