import { useEffect, useState } from 'react';
import { RefreshCw, Search, Plus, CheckCircle2, AlertCircle } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import { ENROLLMENT_STATUS_LABELS, type UserRole } from '../lib/shared-types.ts';

interface Course {
  courseId: string;
  courseName: string;
  startDate: string;
  endDate: string;
  venue: string;
  status: string;
  confirmedCount: number;
  pendingCount: number;
  completedCount: number;
  cancelledCount: number;
  totalEnrollments: number;
}

interface Learner {
  learnerId: string;
  name: string;
  email: string;
  phone: string;
  status: string;
  source: string;
  suppressed: boolean;
  suppressionReason: string | null;
  enrollments: Array<{
    enrollmentId: string;
    courseId: string;
    courseName: string;
    enrollmentStatus: string;
  }>;
}

interface SyncReport {
  total: number;
  imported: number;
  rejected: number;
  report: Array<{
    learnerId: string;
    name: string;
    rawEmail: string;
    normalizedEmail: string;
    courseId: string;
    outcome: 'IMPORTED' | 'CLEANED_AND_IMPORTED' | 'REJECTED';
    reason: string;
  }>;
}

export function LearnersView({ userRole }: { userRole: UserRole }) {
  const [courses, setCourses] = useState<Course[]>([]);
  const [learners, setLearners] = useState<Learner[]>([]);
  const [courseFilter, setCourseFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncReport, setSyncReport] = useState<SyncReport | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [newLearner, setNewLearner] = useState({
    learnerId: '',
    name: '',
    email: '',
    phone: '',
    courseId: '',
    enrollmentStatus: 'CONFIRMED',
  });

  const canEdit = userRole !== 'LEARNER';

  const loadData = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (courseFilter) qs.set('courseId', courseFilter);
      if (statusFilter) qs.set('status', statusFilter);

      const [cRes, lRes] = await Promise.all([
        authFetch('/api/courses'),
        authFetch(`/api/learners?${qs.toString()}`),
      ]);
      const cJson = await cRes.json();
      const lJson = await lRes.json();
      if (cRes.ok) {
        setCourses(cJson.courses || []);
        if (!newLearner.courseId && cJson.courses?.length) {
          setNewLearner((p) => ({ ...p, courseId: cJson.courses[0].courseId }));
        }
      }
      if (lRes.ok) setLearners(lJson.learners || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseFilter, statusFilter]);

  const handleSyncPlatform = async () => {
    setSyncing(true);
    setFormError(null);
    try {
      const res = await authFetch('/api/learners/sync-platform', { method: 'POST' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'ซิงก์ข้อมูลไม่สำเร็จ');
      setSyncReport(json);
      await loadData();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'เกิดข้อผิดพลาด');
    } finally {
      setSyncing(false);
    }
  };

  const handleAddLearner = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    try {
      const res = await authFetch('/api/learners', {
        method: 'POST',
        body: JSON.stringify(newLearner),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'เพิ่มผู้เรียนไม่สำเร็จ');
      setShowAdd(false);
      setNewLearner({
        learnerId: '',
        name: '',
        email: '',
        phone: '',
        courseId: courses[0]?.courseId || '',
        enrollmentStatus: 'CONFIRMED',
      });
      await loadData();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'เกิดข้อผิดพลาด');
    }
  };

  const filteredLearners = learners.filter((l) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      l.learnerId.toLowerCase().includes(q) ||
      l.name.toLowerCase().includes(q) ||
      l.email.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">ข้อมูลหลักสูตร ผู้เรียน และคุณภาพข้อมูล</h2>
          <p className="text-sm text-slate-600 mt-1">
            ใช้รหัส LearnerID และ CourseID เป็นคีย์อ้างอิงหลัก พร้อมตรวจสอบอีเมลซ้ำ/ผิดรูปแบบและสถานะระงับการส่ง
          </p>
        </div>
        {canEdit && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSyncPlatform}
              disabled={syncing}
              className="px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 flex items-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              จำลองซิงก์ API ต้นทาง (ตรวจคุณภาพ)
            </button>
            <button
              type="button"
              onClick={() => setShowAdd((v) => !v)}
              className="px-3.5 py-2 text-xs font-medium text-white bg-[#0F4C5C] hover:bg-[#0B3945] flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              เพิ่มผู้เรียน
            </button>
          </div>
        )}
      </div>

      {formError && (
        <div className="p-3 bg-red-50 border border-red-200 text-sm text-red-700">{formError}</div>
      )}

      {/* Reconciliation & Exception Report after Sync */}
      {syncReport && (
        <div className="bg-white border border-slate-200 p-5">
          <div className="flex items-center justify-between gap-4 pb-3 border-b border-slate-100">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                รายงานผลการตรวจสอบคุณภาพข้อมูล (Reconciliation & Exception Report)
              </h3>
              <p className="text-xs text-slate-600 mt-0.5 tabular-nums">
                ทั้งหมด {syncReport.total} รายการ · นำเข้าสำเร็จ{' '}
                <span className="text-emerald-700 font-medium">{syncReport.imported}</span> · ปฏิเสธ{' '}
                <span className="text-red-700 font-medium">{syncReport.rejected}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSyncReport(null)}
              className="text-xs text-slate-500 hover:text-slate-900 cursor-pointer"
            >
              ปิดรายงาน
            </button>
          </div>
          <div className="overflow-x-auto mt-3">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-200">
                  <th className="py-2 pr-4 font-medium">รหัส</th>
                  <th className="py-2 pr-4 font-medium">ชื่อ-สกุล</th>
                  <th className="py-2 pr-4 font-medium">อีเมลต้นทาง → หลังทำความสะอาด</th>
                  <th className="py-2 pr-4 font-medium">หลักสูตร</th>
                  <th className="py-2 pr-4 font-medium">ผลลัพธ์</th>
                  <th className="py-2 font-medium">เหตุผล</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {syncReport.report.map((r) => (
                  <tr key={r.learnerId}>
                    <td className="py-2 pr-4 font-mono tabular-nums">{r.learnerId}</td>
                    <td className="py-2 pr-4">{r.name}</td>
                    <td className="py-2 pr-4 font-mono">
                      {r.rawEmail !== r.normalizedEmail
                        ? `"${r.rawEmail}" → ${r.normalizedEmail}`
                        : r.normalizedEmail}
                    </td>
                    <td className="py-2 pr-4 font-mono">{r.courseId}</td>
                    <td className="py-2 pr-4">
                      {r.outcome === 'REJECTED' ? (
                        <span className="inline-flex items-center gap-1 text-red-700 font-medium">
                          <AlertCircle className="w-3.5 h-3.5" /> ปฏิเสธ
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" />{' '}
                          {r.outcome === 'CLEANED_AND_IMPORTED' ? 'ทำความสะอาด & นำเข้า' : 'นำเข้าแล้ว'}
                        </span>
                      )}
                    </td>
                    <td className="py-2 text-slate-600">{r.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Add Learner Form */}
      {showAdd && (
        <form onSubmit={handleAddLearner} className="bg-white border border-slate-200 p-5 space-y-4">
          <div className="text-sm font-semibold text-slate-900">เพิ่มข้อมูลผู้เรียนและลงทะเบียนหลักสูตร</div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <input
              required
              placeholder="รหัสผู้เรียน เช่น LRN-1020"
              value={newLearner.learnerId}
              onChange={(e) => setNewLearner({ ...newLearner, learnerId: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 bg-white focus:outline-none focus:border-[#0F4C5C]"
            />
            <input
              required
              placeholder="ชื่อ-นามสกุล"
              value={newLearner.name}
              onChange={(e) => setNewLearner({ ...newLearner, name: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 bg-white focus:outline-none focus:border-[#0F4C5C]"
            />
            <input
              required
              type="email"
              placeholder="อีเมล"
              value={newLearner.email}
              onChange={(e) => setNewLearner({ ...newLearner, email: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 bg-white focus:outline-none focus:border-[#0F4C5C]"
            />
            <input
              placeholder="เบอร์โทรศัพท์"
              value={newLearner.phone}
              onChange={(e) => setNewLearner({ ...newLearner, phone: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 bg-white focus:outline-none focus:border-[#0F4C5C]"
            />
            <select
              value={newLearner.courseId}
              onChange={(e) => setNewLearner({ ...newLearner, courseId: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 bg-white focus:outline-none focus:border-[#0F4C5C]"
            >
              {courses.map((c) => (
                <option key={c.courseId} value={c.courseId}>
                  {c.courseId} — {c.courseName}
                </option>
              ))}
            </select>
            <select
              value={newLearner.enrollmentStatus}
              onChange={(e) => setNewLearner({ ...newLearner, enrollmentStatus: e.target.value })}
              className="px-3 py-2 text-sm border border-slate-300 bg-white focus:outline-none focus:border-[#0F4C5C]"
            >
              {Object.entries(ENROLLMENT_STATUS_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 cursor-pointer"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] hover:bg-[#0B3945] cursor-pointer"
            >
              บันทึกผู้เรียน
            </button>
          </div>
        </form>
      )}

      {/* Courses Summary Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {courses.map((c) => (
          <button
            key={c.courseId}
            type="button"
            onClick={() => setCourseFilter(courseFilter === c.courseId ? '' : c.courseId)}
            className={`text-left p-5 bg-white border transition-colors cursor-pointer ${
              courseFilter === c.courseId ? 'border-[#0F4C5C] bg-[#ECF4F6]/40' : 'border-slate-200 hover:border-slate-300'
            }`}
          >
            <div className="text-xs font-mono text-slate-500 tabular-nums">
              {c.courseId} · {c.startDate}
            </div>
            <div className="text-sm font-semibold text-slate-900 mt-1 line-clamp-1">{c.courseName}</div>
            <div className="mt-3 text-xs text-slate-600 tabular-nums">
              ยืนยันแล้ว {c.confirmedCount} · รอยืนยัน {c.pendingCount} · จบแล้ว {c.completedCount}
            </div>
          </button>
        ))}
      </div>

      {/* Learners Table */}
      <div className="bg-white border border-slate-200">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              placeholder="ค้นหาด้วยรหัส ชื่อ หรืออีเมล..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-300 focus:outline-none focus:border-[#0F4C5C]"
            />
          </div>
          <div className="flex items-center gap-2">
            <select
              value={courseFilter}
              onChange={(e) => setCourseFilter(e.target.value)}
              className="px-3 py-1.5 text-xs border border-slate-300 bg-white"
            >
              <option value="">ทุกหลักสูตร</option>
              {courses.map((c) => (
                <option key={c.courseId} value={c.courseId}>
                  {c.courseId}
                </option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-1.5 text-xs border border-slate-300 bg-white"
            >
              <option value="">ทุกสถานะลงทะเบียน</option>
              {Object.entries(ENROLLMENT_STATUS_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-500 border-b border-slate-200 bg-slate-50/70">
                <th className="py-3 px-5 font-medium">รหัสผู้เรียน</th>
                <th className="py-3 px-4 font-medium">ชื่อ-สกุล</th>
                <th className="py-3 px-4 font-medium">อีเมล</th>
                <th className="py-3 px-4 font-medium">หลักสูตรและสถานะ</th>
                <th className="py-3 px-5 font-medium">สถานะการส่งอีเมล</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-500">
                    กำลังโหลดข้อมูลผู้เรียน...
                  </td>
                </tr>
              ) : filteredLearners.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-500">
                    ไม่พบข้อมูลผู้เรียนตามเงื่อนไขที่ค้นหา
                  </td>
                </tr>
              ) : (
                filteredLearners.map((l) => (
                  <tr key={l.learnerId} className="hover:bg-slate-50/70">
                    <td className="py-3 px-5 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                      {l.learnerId}
                    </td>
                    <td className="py-3 px-4 font-medium text-slate-900 whitespace-nowrap">{l.name}</td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-600">{l.email}</td>
                    <td className="py-3 px-4 text-xs text-slate-600">
                      {l.enrollments.length === 0
                        ? '—'
                        : l.enrollments
                            .map(
                              (e) =>
                                `${e.courseId} (${ENROLLMENT_STATUS_LABELS[e.enrollmentStatus] || e.enrollmentStatus})`,
                            )
                            .join(' · ')}
                    </td>
                    <td className="py-3 px-5 text-xs whitespace-nowrap">
                      {l.suppressed ? (
                        <span className="text-red-700 font-medium">
                          ระงับการส่ง ({l.suppressionReason})
                        </span>
                      ) : l.status !== 'ACTIVE' ? (
                        <span className="text-slate-500">บัญชีไม่ใช้งาน ({l.status})</span>
                      ) : (
                        <span className="text-emerald-700">ส่งได้ปกติ</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
