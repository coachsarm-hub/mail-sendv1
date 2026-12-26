import { useEffect, useState } from 'react';
import { Bot, Plus, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import {
  INBOUND_CATEGORY_LABELS,
  INBOUND_REVIEW_LABELS,
  type InboundCategory,
  type InboundReviewStatus,
} from '../lib/shared-types.ts';

interface InboundEmail {
  id: number;
  messageId: string;
  senderName: string;
  senderEmail: string;
  learnerId: string | null;
  courseId: string | null;
  courseName: string;
  subject: string;
  body: string;
  receivedAt: string;
  aiCategory: InboundCategory | null;
  aiConfidence: number | null;
  aiSummary: string | null;
  aiDraftReply: string | null;
  aiRiskFlags: string[] | null;
  aiProcessedAt: string | null;
  reviewStatus: InboundReviewStatus;
  verifiedCategory: InboundCategory | null;
  staffReplyDraft: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
}

export function InboundView() {
  const [emails, setEmails] = useState<InboundEmail[]>([]);
  const [selected, setSelected] = useState<InboundEmail | null>(null);
  const [loading, setLoading] = useState(true);
  const [aiBusy, setAiBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showSim, setShowSim] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [verifyCategory, setVerifyCategory] = useState<InboundCategory>('INFO_REQUEST');
  const [replyText, setReplyText] = useState('');
  const [addToSuppression, setAddToSuppression] = useState(false);
  const [simForm, setSimForm] = useState({
    senderName: 'ธนากร พิทักษ์กิจ',
    senderEmail: 'thanakorn.p@example.com',
    courseId: 'CRS-2026-01',
    subject: 'ขอหยุดรับอีเมลแจ้งข่าวสารชั่วคราว',
    body: 'สวัสดีครับ ช่วงนี้ผมติดงานต่างประเทศยาว 3 เดือน ขอยกเลิกการรับอีเมลแจ้งข่าวสารหลักสูตรไว้ก่อนนะครับ หากต้องการสมัครใหม่จะติดต่อกลับเอง เบอร์ 082-345-6789',
  });

  const load = async (keepId?: number) => {
    setLoading(true);
    try {
      const res = await authFetch('/api/inbound');
      const json = await res.json();
      if (res.ok) {
        const list: InboundEmail[] = json.emails || [];
        setEmails(list);
        const next = keepId ? list.find((e) => e.id === keepId) : selected ? list.find((e) => e.id === selected.id) : list[0];
        if (next) selectEmail(next);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectEmail = (e: InboundEmail) => {
    setSelected(e);
    setVerifyCategory(e.verifiedCategory || e.aiCategory || 'INFO_REQUEST');
    setReplyText(e.staffReplyDraft || e.aiDraftReply || '');
    setAddToSuppression((e.verifiedCategory || e.aiCategory) === 'OPT_OUT');
    setFeedback(null);
  };

  const handleClassifyWithAI = async () => {
    if (!selected) return;
    setAiBusy(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/ai/classify-inbound', {
        method: 'POST',
        body: JSON.stringify({ inboundId: selected.id }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'AI วิเคราะห์ไม่สำเร็จ');
      await load(selected.id);
      setFeedback({
        type: 'ok',
        text: `Gemini AI วิเคราะห์เรียบร้อย (ปกปิดข้อมูล PII ${json.redactedCount} จุดก่อนส่งวิเคราะห์) — กรุณาตรวจสอบและยืนยันก่อนดำเนินการ`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'เกิดข้อผิดพลาด' });
    } finally {
      setAiBusy(false);
    }
  };

  const handleVerify = async (nextStatus: 'VERIFIED' | 'REPLIED' | 'ESCALATED') => {
    if (!selected) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await authFetch(`/api/inbound/${selected.id}/verify`, {
        method: 'POST',
        body: JSON.stringify({
          verifiedCategory: verifyCategory,
          staffReplyDraft: replyText,
          reviewStatus: nextStatus,
          addToSuppression,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'บันทึกไม่สำเร็จ');
      await load(selected.id);
      setFeedback({
        type: 'ok',
        text:
          addToSuppression || verifyCategory === 'OPT_OUT'
            ? 'บันทึกการยืนยันและเพิ่มอีเมลเข้า SuppressionList เรียบร้อยแล้ว'
            : 'บันทึกการยืนยันและร่างคำตอบโดยเจ้าหน้าที่เรียบร้อยแล้ว',
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'เกิดข้อผิดพลาด' });
    } finally {
      setSaving(false);
    }
  };

  const handleSimulate = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await authFetch('/api/inbound/simulate', {
      method: 'POST',
      body: JSON.stringify(simForm),
    });
    const json = await res.json();
    if (res.ok) {
      setShowSim(false);
      await load(json.email.id);
      setFeedback({ type: 'ok', text: 'รับอีเมลขาเข้าจำลองเข้าคิวเรียบร้อยแล้ว' });
    } else {
      setFeedback({ type: 'err', text: json.error || 'จำลองไม่สำเร็จ' });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">กล่องอีเมลขาเข้าและ AI ช่วยจัดหมวดหมู่</h2>
          <p className="text-sm text-slate-600 mt-1">
            AI ทำหน้าที่เสนอประเภท สรุปความ และร่างคำตอบเท่านั้น (ปกปิด PII และป้องกัน Prompt Injection) ไม่ส่งตอบเองอัตโนมัติ
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowSim((v) => !v)}
          className="px-3.5 py-2 text-xs font-medium text-white bg-[#0F4C5C] hover:bg-[#0B3945] flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          จำลองรับอีเมลขาเข้า
        </button>
      </div>

      {showSim && (
        <form onSubmit={handleSimulate} className="bg-white border border-slate-200 p-5 space-y-3">
          <div className="text-sm font-semibold text-slate-900">จำลองข้อความตอบกลับจากผู้เรียน</div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input
              required
              placeholder="ชื่อผู้ส่ง"
              value={simForm.senderName}
              onChange={(e) => setSimForm({ ...simForm, senderName: e.target.value })}
              className="px-3 py-2 text-xs border border-slate-300"
            />
            <input
              required
              type="email"
              placeholder="อีเมลผู้ส่ง"
              value={simForm.senderEmail}
              onChange={(e) => setSimForm({ ...simForm, senderEmail: e.target.value })}
              className="px-3 py-2 text-xs border border-slate-300"
            />
            <input
              placeholder="รหัสหลักสูตร (เช่น CRS-2026-01)"
              value={simForm.courseId}
              onChange={(e) => setSimForm({ ...simForm, courseId: e.target.value })}
              className="px-3 py-2 text-xs border border-slate-300"
            />
          </div>
          <input
            required
            placeholder="หัวเรื่อง"
            value={simForm.subject}
            onChange={(e) => setSimForm({ ...simForm, subject: e.target.value })}
            className="w-full px-3 py-2 text-xs border border-slate-300"
          />
          <textarea
            required
            rows={3}
            placeholder="เนื้อหาอีเมล"
            value={simForm.body}
            onChange={(e) => setSimForm({ ...simForm, body: e.target.value })}
            className="w-full px-3 py-2 text-xs border border-slate-300"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowSim(false)}
              className="px-3 py-1.5 text-xs border border-slate-300 cursor-pointer"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              className="px-3 py-1.5 text-xs text-white bg-[#0F4C5C] cursor-pointer"
            >
              ส่งเข้าคิว
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Email List */}
        <div className="xl:col-span-4 bg-white border border-slate-200 divide-y divide-slate-100">
          {loading ? (
            <div className="p-6 text-center text-xs text-slate-500">กำลังโหลด...</div>
          ) : emails.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">ไม่มีอีเมลขาเข้า</div>
          ) : (
            emails.map((e) => {
              const sm = INBOUND_REVIEW_LABELS[e.reviewStatus];
              return (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => selectEmail(e)}
                  className={`w-full text-left px-5 py-4 transition-colors cursor-pointer ${
                    selected?.id === e.id ? 'bg-[#ECF4F6]' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-slate-500 font-mono">{e.courseId || 'ไม่ระบุ'}</span>
                    <span className={`font-medium ${sm.colorClass}`}>{sm.label}</span>
                  </div>
                  <div className="text-sm font-medium text-slate-900 mt-1 line-clamp-1">
                    {e.subject}
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5 truncate">
                    {e.senderName} · {e.senderEmail}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Email Detail + AI Assistant */}
        <div className="xl:col-span-8 space-y-5">
          {!selected ? (
            <div className="bg-white border border-slate-200 p-10 text-center text-sm text-slate-500">
              เลือกอีเมลจากรายการด้านซ้ายเพื่อตรวจสอบ
            </div>
          ) : (
            <>
              {feedback && (
                <div
                  className={`p-3 text-xs border ${
                    feedback.type === 'ok'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-red-50 border-red-200 text-red-700'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              <div className="bg-white border border-slate-200 p-6 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
                  <div>
                    <div className="text-xs text-slate-500 font-mono">
                      {selected.messageId} · {selected.courseName}
                    </div>
                    <h3 className="text-base font-semibold text-slate-900 mt-1">
                      {selected.subject}
                    </h3>
                    <div className="text-xs text-slate-600 mt-1">
                      จาก: {selected.senderName} ({selected.senderEmail}) ·{' '}
                      {selected.learnerId
                        ? `เชื่อมโยงรหัสผู้เรียน ${selected.learnerId} (ไม่ถือเป็นหลักฐานยืนยันตัวตนอัตโนมัติ)`
                        : 'ไม่พบรหัสผู้เรียนที่ตรงกัน'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleClassifyWithAI}
                    disabled={aiBusy}
                    className="px-3.5 py-2 text-xs font-medium text-[#0F4C5C] bg-[#ECF4F6] border border-[#0F4C5C]/25 hover:bg-[#dfeef1] flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60"
                  >
                    <Bot className="w-3.5 h-3.5" />
                    {aiBusy ? 'Gemini AI กำลังวิเคราะห์...' : 'ให้ AI วิเคราะห์ & ร่างคำตอบ'}
                  </button>
                </div>

                <div className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
                  {selected.body}
                </div>
              </div>

              {/* AI Suggestion Box */}
              {selected.aiCategory && (
                <div className="bg-white border border-slate-200 p-6 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                      <Bot className="w-4 h-4 text-[#0F4C5C]" />
                      ข้อเสนอแนะจาก Gemini AI
                    </div>
                    <div className="text-xs text-slate-600 font-mono tabular-nums">
                      หมวดที่เสนอ: {INBOUND_CATEGORY_LABELS[selected.aiCategory]} · ความมั่นใจ{' '}
                      {selected.aiConfidence}%
                    </div>
                  </div>
                  <div className="text-sm text-slate-700">
                    <span className="font-medium text-slate-900">สรุปใจความ:</span> {selected.aiSummary}
                  </div>
                  {selected.aiRiskFlags && selected.aiRiskFlags.length > 0 && (
                    <div className="p-3 bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <div>
                        <span className="font-semibold">ตรวจพบความเสี่ยง:</span>{' '}
                        {selected.aiRiskFlags.join(' · ')}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Human Review & Decision */}
              <div className="bg-white border border-slate-200 p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900">
                    การตรวจสอบและยืนยันโดยเจ้าหน้าที่ (Human-in-the-loop)
                  </h3>
                  {selected.reviewedBy && (
                    <span className="text-xs text-emerald-700 flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      ตรวจโดย {selected.reviewedBy}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      ยืนยันหมวดหมู่จริง
                    </label>
                    <select
                      value={verifyCategory}
                      onChange={(e) => {
                        const val = e.target.value as InboundCategory;
                        setVerifyCategory(val);
                        if (val === 'OPT_OUT') setAddToSuppression(true);
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-300 bg-white"
                    >
                      {Object.entries(INBOUND_CATEGORY_LABELS).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex items-end pb-2">
                    <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={addToSuppression}
                        onChange={(e) => setAddToSuppression(e.target.checked)}
                      />
                      เพิ่มอีเมลผู้ส่งเข้า SuppressionList (หยุดส่งแคมเปญถัดไป)
                    </label>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    ร่างคำตอบของเจ้าหน้าที่ (แก้ไขได้ก่อนส่งจริงในอนาคต)
                  </label>
                  <textarea
                    rows={5}
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder="กดให้ AI ร่างคำตอบ หรือพิมพ์คำตอบเองที่นี่..."
                    className="w-full px-3 py-2 text-sm border border-slate-300"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleVerify('ESCALATED')}
                    className="px-3.5 py-2 text-xs font-medium text-red-700 border border-red-300 hover:bg-red-50 cursor-pointer"
                  >
                    ส่งต่อหัวหน้างาน
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleVerify('VERIFIED')}
                    className="px-3.5 py-2 text-xs font-medium text-slate-800 border border-slate-300 hover:bg-slate-50 cursor-pointer"
                  >
                    ยืนยันหมวดหมู่
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleVerify('REPLIED')}
                    className="px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] hover:bg-[#0B3945] cursor-pointer"
                  >
                    บันทึกการตอบกลับ (Sandbox)
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
