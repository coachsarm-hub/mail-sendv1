import { useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import {
  ENROLLMENT_STATUS_LABELS,
  INBOUND_REVIEW_LABELS,
  type InboundReviewStatus,
} from '../lib/shared-types.ts';

interface PortalData {
  learner: {
    learnerId: string;
    name: string;
    email: string;
    phone: string;
    status: string;
  } | null;
  enrollments: Array<{
    enrollmentId: string;
    courseId: string;
    courseName: string;
    startDate: string;
    endDate: string;
    venue: string;
    enrollmentStatus: string;
  }>;
  receivedEmails: Array<{
    id: number;
    campaignId: string;
    campaignName: string;
    subject: string;
    courseId: string;
    sentAt: string;
    providerMessageId: string | null;
  }>;
  sentQuestions: Array<{
    id: number;
    subject: string;
    body: string;
    receivedAt: string;
    reviewStatus: InboundReviewStatus;
    courseId: string | null;
  }>;
}

export function LearnerPortalView() {
  const [data, setData] = useState<PortalData | null>(null);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState({ courseId: '', subject: '', body: '' });
  const [sending, setSending] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await authFetch('/api/learner-portal');
      const json = await res.json();
      if (res.ok) {
        setData(json);
        if (!form.courseId && json.enrollments?.length) {
          setForm((p) => ({ ...p, courseId: json.enrollments[0].courseId }));
        }
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleAsk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data?.learner) return;
    setSending(true);
    setMsg(null);
    try {
      const res = await authFetch('/api/learner-portal/ask', {
        method: 'POST',
        body: JSON.stringify({
          learnerId: data.learner.learnerId,
          courseId: form.courseId || null,
          subject: form.subject,
          body: form.body,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'ส่งคำถามไม่สำเร็จ');
      setForm({ ...form, subject: '', body: '' });
      setMsg('ส่งข้อความถึงเจ้าหน้าที่เรียบร้อยแล้ว ข้อความจะปรากฏในกล่องอีเมลขาเข้าทันที');
      load();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'เกิดข้อผิดพลาด');
    } finally {
      setSending(false);
    }
  };

  if (loading) {
    return <div className="p-6 text-sm text-slate-500">กำลังโหลดข้อมูลพอร์ทัลผู้เรียน...</div>;
  }

  if (!data?.learner) {
    return (
      <div className="bg-white border border-slate-200 p-8 text-sm text-slate-600">
        ยังไม่มีรหัสผู้เรียนเชื่อมโยงกับบัญชีนี้ กรุณาสลับบทบาททดสอบเป็น “คุณกมลชนก แสงทอง (Learner)” เพื่อดูมุมมองผู้เรียน
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-slate-900">พื้นที่สำหรับผู้เรียน (Learner Self-View)</h2>
        <p className="text-sm text-slate-600 mt-1">
          แสดงเฉพาะข้อมูลการลงทะเบียนและอีเมลของ <span className="font-medium text-slate-900">{data.learner.name}</span> ({data.learner.learnerId}) เท่านั้น
        </p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 space-y-6">
          <div className="bg-white border border-slate-200">
            <div className="px-5 py-4 border-b border-slate-200 text-sm font-semibold text-slate-900">
              หลักสูตรที่ลงทะเบียน
            </div>
            <div className="divide-y divide-slate-100">
              {data.enrollments.map((e) => (
                <div key={e.enrollmentId} className="px-5 py-4">
                  <div className="text-xs font-mono text-slate-500">
                    {e.courseId} · {e.startDate} – {e.endDate}
                  </div>
                  <div className="text-sm font-medium text-slate-900 mt-0.5">{e.courseName}</div>
                  <div className="text-xs text-slate-600 mt-1">
                    {e.venue} · สถานะ:{' '}
                    <span className="font-medium text-emerald-700">
                      {ENROLLMENT_STATUS_LABELS[e.enrollmentStatus] || e.enrollmentStatus}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white border border-slate-200">
            <div className="px-5 py-4 border-b border-slate-200 text-sm font-semibold text-slate-900">
              ประวัติอีเมลที่ได้รับจากศูนย์อบรม
            </div>
            {data.receivedEmails.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">ยังไม่มีอีเมลที่ส่งถึงคุณ</div>
            ) : (
              <div className="divide-y divide-slate-100">
                {data.receivedEmails.map((m) => (
                  <div key={m.id} className="px-5 py-4">
                    <div className="text-xs font-mono text-slate-500 tabular-nums">
                      {m.courseId} · {new Date(m.sentAt).toLocaleString('th-TH')}
                    </div>
                    <div className="text-sm font-medium text-slate-900 mt-0.5">{m.subject}</div>
                    <div className="text-xs text-slate-500 mt-1">{m.campaignName}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="xl:col-span-5 space-y-6">
          <form onSubmit={handleAsk} className="bg-white border border-slate-200 p-6 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">ส่งคำถาม / แจ้งแก้ไขข้อมูลถึงเจ้าหน้าที่</h3>
            {msg && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
                {msg}
              </div>
            )}
            <div>
              <label className="block text-xs text-slate-600 mb-1">หลักสูตรที่เกี่ยวข้อง</label>
              <select
                value={form.courseId}
                onChange={(e) => setForm({ ...form, courseId: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-300 bg-white"
              >
                {data.enrollments.map((e) => (
                  <option key={e.courseId} value={e.courseId}>
                    {e.courseId} — {e.courseName}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">หัวข้อ</label>
              <input
                required
                value={form.subject}
                onChange={(e) => setForm({ ...form, subject: e.target.value })}
                placeholder="เช่น ขอเปลี่ยนอีเมลรับเอกสารอบรม"
                className="w-full px-3 py-2 text-xs border border-slate-300"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">รายละเอียด</label>
              <textarea
                required
                rows={4}
                value={form.body}
                onChange={(e) => setForm({ ...form, body: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-300"
              />
            </div>
            <button
              type="submit"
              disabled={sending}
              className="w-full py-2.5 text-xs font-medium text-white bg-[#0F4C5C] hover:bg-[#0B3945] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <Send className="w-3.5 h-3.5" />
              {sending ? 'กำลังส่ง...' : 'ส่งคำถามถึงเจ้าหน้าที่'}
            </button>
          </form>

          <div className="bg-white border border-slate-200 p-6 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">ประวัติคำถามที่คุณส่ง</h3>
            {data.sentQuestions.length === 0 ? (
              <div className="text-xs text-slate-500">ยังไม่มีรายการ</div>
            ) : (
              <div className="divide-y divide-slate-100">
                {data.sentQuestions.map((q) => (
                  <div key={q.id} className="py-2.5 text-xs">
                    <div className="flex justify-between gap-2">
                      <span className="font-medium text-slate-900">{q.subject}</span>
                      <span className={INBOUND_REVIEW_LABELS[q.reviewStatus].colorClass}>
                        {INBOUND_REVIEW_LABELS[q.reviewStatus].label}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1 tabular-nums">
                      {new Date(q.receivedAt).toLocaleString('th-TH')}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
