import { useEffect, useState } from 'react';
import {
  Plus,
  Send,
  ShieldCheck,
  XCircle,
  RotateCcw,
  Ban,
  Edit3,
  Bot,
  AlertTriangle,
  CheckSquare,
  ArrowLeft,
} from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import {
  CAMPAIGN_STATUS_META,
  ENROLLMENT_STATUS_LABELS,
  PRE_SEND_CHECKLIST,
  RECIPIENT_STATUS_LABELS,
  renderTemplateText,
  type CampaignStatus,
  type RecipientSendStatus,
  type UserRole,
} from '../lib/shared-types.ts';

interface CampaignSummary {
  campaignId: string;
  name: string;
  objective: string;
  courseId: string;
  courseName: string;
  templateId: string;
  enrollmentStatuses: string[];
  subjectSnapshot: string;
  bodySnapshot: string;
  attachmentName: string;
  version: number;
  status: CampaignStatus;
  recipientCount: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  batchSize: number;
  rateLimitPerMin: number;
  aiRiskSummary: {
    riskLevel: string;
    warnings: string[];
    suggestions: string[];
    checkedVariables: string[];
    footerOk: boolean;
    analyzedAt: string;
  } | null;
  createdById: string;
  createdByName: string;
  approvedByName: string | null;
  approvedAt: string | null;
  rejectedReason: string | null;
  updatedAt: string;
}

interface CampaignDetail {
  campaign: CampaignSummary;
  course: {
    courseId: string;
    courseName: string;
    startDate: string;
    endDate: string;
    venue: string;
  } | null;
  recipients: Array<{
    id: number;
    learnerId: string;
    learnerName: string;
    email: string;
    idempotencyKey: string;
    sendStatus: RecipientSendStatus;
    providerMessageId: string | null;
    retryCount: number;
    lastError: string | null;
    sentAt: string | null;
  }>;
  approvalLogs: Array<{
    approvalId: number;
    campaignVersion: number;
    approverName: string;
    approverRole: string;
    decision: string;
    reason: string;
    recipientSnapshotCount: number;
    timestamp: string;
  }>;
  emailLogs: Array<{
    logId: number;
    eventType: string;
    learnerId: string;
    email: string;
    idempotencyKey: string;
    errorMessage: string | null;
    timestamp: string;
  }>;
}

interface CourseOpt {
  courseId: string;
  courseName: string;
  startDate: string;
  endDate: string;
  venue: string;
}

interface TemplateOpt {
  templateId: string;
  name: string;
  subject: string;
  body: string;
  version: number;
}

interface Props {
  userRole: UserRole;
  currentUid: string;
  initialCampaignId?: string | null;
  onClearInitialCampaign?: () => void;
}

export function CampaignsView({
  userRole,
  currentUid,
  initialCampaignId,
  onClearInitialCampaign,
}: Props) {
  const [campaigns, setCampaigns] = useState<CampaignSummary[]>([]);
  const [courses, setCourses] = useState<CourseOpt[]>([]);
  const [templates, setTemplates] = useState<TemplateOpt[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialCampaignId || null);
  const [detail, setDetail] = useState<CampaignDetail | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [showCreate, setShowCreate] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err' | 'warn'; text: string } | null>(null);

  // Create form state
  const [createForm, setCreateForm] = useState({
    name: '',
    objective: '',
    courseId: '',
    templateId: '',
    enrollmentStatuses: ['CONFIRMED'] as string[],
    subjectSnapshot: '',
    bodySnapshot: '',
    attachmentName: '',
  });
  const [previewSnapshot, setPreviewSnapshot] = useState<{
    eligible: Array<{ learnerId: string; learnerName: string; email: string }>;
    suppressed: Array<{ learnerId: string; learnerName: string; email: string; reason: string }>;
    duplicates: Array<{ learnerId: string; email: string }>;
  } | null>(null);

  // Edit form state
  const [editForm, setEditForm] = useState({
    name: '',
    objective: '',
    enrollmentStatuses: ['CONFIRMED'] as string[],
    subjectSnapshot: '',
    bodySnapshot: '',
    attachmentName: '',
  });

  // Approval / Reject / Send controls
  const [checkedItems, setCheckedItems] = useState<boolean[]>(
    () => PRE_SEND_CHECKLIST.map(() => false),
  );
  const [approvalReason, setApprovalReason] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [overrideFourEyes, setOverrideFourEyes] = useState(false);
  const [simulateTempFailure, setSimulateTempFailure] = useState(true);
  const [simulateBounce, setSimulateBounce] = useState(false);

  const canApprove = userRole === 'SUPER_ADMIN' || userRole === 'ADMIN';

  const loadList = async () => {
    setLoading(true);
    try {
      const [cmpRes, cRes, tRes] = await Promise.all([
        authFetch('/api/campaigns'),
        authFetch('/api/courses'),
        authFetch('/api/templates'),
      ]);
      const [cmpJson, cJson, tJson] = await Promise.all([
        cmpRes.json(),
        cRes.json(),
        tRes.json(),
      ]);
      if (cmpRes.ok) setCampaigns(cmpJson.campaigns || []);
      if (cRes.ok) {
        setCourses(cJson.courses || []);
        if (!createForm.courseId && cJson.courses?.length) {
          setCreateForm((p) => ({ ...p, courseId: cJson.courses[0].courseId }));
        }
      }
      if (tRes.ok) {
        setTemplates(tJson.templates || []);
        if (!createForm.templateId && tJson.templates?.length) {
          const tpl = tJson.templates[0];
          setCreateForm((p) => ({
            ...p,
            templateId: tpl.templateId,
            subjectSnapshot: tpl.subject,
            bodySnapshot: tpl.body,
          }));
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const loadDetail = async (id: string) => {
    const res = await authFetch(`/api/campaigns/${id}`);
    const json = await res.json();
    if (res.ok) {
      setDetail(json);
      setEditForm({
        name: json.campaign.name,
        objective: json.campaign.objective,
        enrollmentStatuses: json.campaign.enrollmentStatuses || ['CONFIRMED'],
        subjectSnapshot: json.campaign.subjectSnapshot,
        bodySnapshot: json.campaign.bodySnapshot,
        attachmentName: json.campaign.attachmentName || '',
      });
    }
  };

  useEffect(() => {
    loadList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (initialCampaignId) {
      setSelectedId(initialCampaignId);
      setShowCreate(false);
      onClearInitialCampaign?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCampaignId]);

  useEffect(() => {
    if (selectedId) {
      loadDetail(selectedId);
      setFeedback(null);
      setShowRejectBox(false);
      setShowEdit(false);
      setOverrideFourEyes(false);
    } else {
      setDetail(null);
    }
  }, [selectedId]);

  const handlePreviewRecipients = async (courseId: string, statuses: string[]) => {
    if (!courseId || statuses.length === 0) {
      setPreviewSnapshot(null);
      return;
    }
    const res = await authFetch('/api/campaigns/preview-recipients', {
      method: 'POST',
      body: JSON.stringify({ courseId, enrollmentStatuses: statuses }),
    });
    const json = await res.json();
    if (res.ok) setPreviewSnapshot(json);
  };

  useEffect(() => {
    if (showCreate && createForm.courseId && createForm.enrollmentStatuses.length > 0) {
      handlePreviewRecipients(createForm.courseId, createForm.enrollmentStatuses);
    }
  }, [showCreate, createForm.courseId, createForm.enrollmentStatuses]);

  const toggleEnrollmentStatus = (
    list: string[],
    val: string,
    setter: (next: string[]) => void,
  ) => {
    setter(list.includes(val) ? list.filter((s) => s !== val) : [...list, val]);
  };

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/campaigns', {
        method: 'POST',
        body: JSON.stringify(createForm),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'สร้างแคมเปญไม่สำเร็จ');
      setShowCreate(false);
      await loadList();
      setSelectedId(json.campaign.campaignId);
      setFeedback({ type: 'ok', text: `สร้างแคมเปญ ${json.campaign.campaignId} (ฉบับร่าง v1) เรียบร้อยแล้ว` });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'เกิดข้อผิดพลาด' });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await authFetch(`/api/campaigns/${selectedId}`, {
        method: 'PUT',
        body: JSON.stringify(editForm),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'แก้ไขแคมเปญไม่สำเร็จ');
      setShowEdit(false);
      await Promise.all([loadDetail(selectedId), loadList()]);
      setFeedback({
        type: json.revokedPreviousApproval ? 'warn' : 'ok',
        text: json.revokedPreviousApproval
          ? `มีการแก้ไขหลังอนุมัติ ระบบยกเลิกการอนุมัติเดิมและสร้างฉบับร่างเวอร์ชัน v${json.campaign.version} อัตโนมัติ (ต้องขออนุมัติใหม่)`
          : `บันทึกการแก้ไขแคมเปญเวอร์ชัน v${json.campaign.version} เรียบร้อยแล้ว`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'เกิดข้อผิดพลาด' });
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (
    url: string,
    body: Record<string, unknown> = {},
    successMsg?: (json: Record<string, unknown>) => string,
  ) => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await authFetch(url, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'ดำเนินการไม่สำเร็จ');
      if (selectedId) await loadDetail(selectedId);
      await loadList();
      if (successMsg) setFeedback({ type: 'ok', text: successMsg(json) });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'เกิดข้อผิดพลาด' });
    } finally {
      setBusy(false);
    }
  };

  const filteredCampaigns = campaigns.filter((c) =>
    statusFilter === 'ALL' ? true : c.status === statusFilter,
  );

  // Detail View
  if (selectedId && detail) {
    const cmp = detail.campaign;
    const meta = CAMPAIGN_STATUS_META[cmp.status];
    const isSelfCreated = cmp.createdById === currentUid;
    const sampleVars = {
      learner_name: detail.recipients[0]?.learnerName || 'กมลชนก แสงทอง',
      learner_id: detail.recipients[0]?.learnerId || 'LRN-1001',
      course_name: detail.course?.courseName || cmp.courseId,
      course_id: cmp.courseId,
      start_date: detail.course?.startDate || '',
      end_date: detail.course?.endDate || '',
      venue: detail.course?.venue || '',
      contact_email: 'training@edu-training.example.th',
    };

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              กลับหน้ารายการ
            </button>
            <div className="min-w-0">
              <div className="text-xs font-mono text-slate-500 tabular-nums">
                {cmp.campaignId} · v{cmp.version} · {cmp.courseId} ·{' '}
                <span className={`font-semibold ${meta.colorClass}`}>{meta.label}</span>
              </div>
              <h2 className="text-lg font-semibold text-slate-900 truncate">{cmp.name}</h2>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!['SENDING', 'SENT', 'CANCELLED'].includes(cmp.status) && (
              <button
                type="button"
                onClick={() => setShowEdit((v) => !v)}
                className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" />
                {cmp.status === 'APPROVED' ? 'แก้ไข (จะยกเลิกอนุมัติเดิม)' : 'แก้ไขแคมเปญ'}
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                runAction(
                  '/api/ai/review-campaign',
                  { campaignId: cmp.campaignId },
                  (json) =>
                    `AI ตรวจเนื้อหาเสร็จแล้ว (ระดับความเสี่ยง: ${(json.review as { riskLevel: string }).riskLevel})`,
                )
              }
              disabled={busy}
              className="px-3 py-2 text-xs font-medium text-[#0F4C5C] bg-[#ECF4F6] border border-[#0F4C5C]/25 hover:bg-[#dfeef1] flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60"
            >
              <Bot className="w-3.5 h-3.5" />
              ให้ AI ตรวจความเสี่ยงเนื้อหา
            </button>
          </div>
        </div>

        {feedback && (
          <div
            className={`p-3.5 text-sm border ${
              feedback.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : feedback.type === 'warn'
                  ? 'bg-amber-50 border-amber-200 text-amber-800'
                  : 'bg-red-50 border-red-200 text-red-700'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {/* Edit Form (demonstrates Edit-After-Approve Revocation & Version Lock!) */}
        {showEdit && (
          <form onSubmit={handleSaveEdit} className="bg-white border border-amber-300 p-6 space-y-4">
            <div className="text-sm font-semibold text-slate-900">
              แก้ไขแคมเปญ {cmp.status === 'APPROVED' && '(คำเตือน: ระบบจะยกเลิกการอนุมัติเดิมและขึ้นเวอร์ชันใหม่)'}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <input
                required
                value={editForm.name}
                onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                placeholder="ชื่อแคมเปญ"
                className="px-3 py-2 text-sm border border-slate-300"
              />
              <input
                value={editForm.attachmentName}
                onChange={(e) => setEditForm({ ...editForm, attachmentName: e.target.value })}
                placeholder="ชื่อไฟล์แนบ (ถ้ามี)"
                className="px-3 py-2 text-sm border border-slate-300"
              />
            </div>
            <input
              required
              value={editForm.subjectSnapshot}
              onChange={(e) => setEditForm({ ...editForm, subjectSnapshot: e.target.value })}
              placeholder="หัวเรื่องอีเมล"
              className="w-full px-3 py-2 text-sm border border-slate-300"
            />
            <textarea
              required
              rows={6}
              value={editForm.bodySnapshot}
              onChange={(e) => setEditForm({ ...editForm, bodySnapshot: e.target.value })}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowEdit(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] hover:bg-[#0B3945] cursor-pointer"
              >
                บันทึกการแก้ไข
              </button>
            </div>
          </form>
        )}

        {/* Top Operational Grid */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left: Preview + AI Review + Recipients */}
          <div className="xl:col-span-7 space-y-6">
            <div className="bg-white border border-slate-200 p-6">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <div>
                  <div className="text-xs text-slate-500">ตัวอย่างอีเมลที่ล็อก Snapshot (v{cmp.version})</div>
                  <div className="text-sm font-semibold text-slate-900 mt-0.5">
                    {renderTemplateText(cmp.subjectSnapshot, sampleVars)}
                  </div>
                </div>
                {cmp.attachmentName && (
                  <div className="text-xs font-mono text-slate-600">{cmp.attachmentName}</div>
                )}
              </div>
              <pre className="mt-4 text-sm text-slate-700 whitespace-pre-wrap font-sans leading-relaxed">
                {renderTemplateText(cmp.bodySnapshot, sampleVars)}
              </pre>
            </div>

            {cmp.aiRiskSummary && (
              <div className="bg-white border border-slate-200 p-6 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                    <Bot className="w-4 h-4 text-[#0F4C5C]" />
                    ผลวิเคราะห์ความเสี่ยงโดย Gemini AI (ช่วยตัดสินใจเท่านั้น)
                  </div>
                  <span
                    className={`text-xs font-semibold ${
                      cmp.aiRiskSummary.riskLevel === 'HIGH'
                        ? 'text-red-700'
                        : cmp.aiRiskSummary.riskLevel === 'MEDIUM'
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                    }`}
                  >
                    ความเสี่ยง: {cmp.aiRiskSummary.riskLevel}
                  </span>
                </div>
                {cmp.aiRiskSummary.warnings.length > 0 && (
                  <div className="text-xs text-amber-800 space-y-1">
                    <div className="font-medium">ข้อควรระวัง:</div>
                    {cmp.aiRiskSummary.warnings.map((w, i) => (
                      <div key={i}>• {w}</div>
                    ))}
                  </div>
                )}
                {cmp.aiRiskSummary.suggestions.length > 0 && (
                  <div className="text-xs text-slate-600 space-y-1">
                    <div className="font-medium text-slate-800">คำแนะนำเพิ่มเติม:</div>
                    {cmp.aiRiskSummary.suggestions.map((s, i) => (
                      <div key={i}>• {s}</div>
                    ))}
                  </div>
                )}
                <div className="text-[11px] text-slate-400">
                  ส่วนท้ายติดต่อ/วัตถุประสงค์: {cmp.aiRiskSummary.footerOk ? 'ครบถ้วน' : 'ควรเพิ่ม'} · วิเคราะห์เมื่อ{' '}
                  {new Date(cmp.aiRiskSummary.analyzedAt).toLocaleString('th-TH')}
                </div>
              </div>
            )}

            {/* Recipient Snapshot */}
            <div className="bg-white border border-slate-200">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  รายชื่อผู้รับที่ล็อก Snapshot (v{cmp.version})
                </h3>
                <span className="text-xs text-slate-500 tabular-nums">
                  ส่งได้ {cmp.recipientCount} · ระงับ {cmp.skippedCount} · สำเร็จ {cmp.sentCount} · ล้มเหลว{' '}
                  {cmp.failedCount}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-slate-500 border-b border-slate-200 bg-slate-50/60">
                      <th className="py-2.5 px-4 font-medium">ผู้เรียน</th>
                      <th className="py-2.5 px-3 font-medium">อีเมล</th>
                      <th className="py-2.5 px-3 font-medium">Idempotency Key</th>
                      <th className="py-2.5 px-4 font-medium">สถานะ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {detail.recipients.map((r) => {
                      const sm = RECIPIENT_STATUS_LABELS[r.sendStatus];
                      return (
                        <tr key={r.id}>
                          <td className="py-2.5 px-4 font-medium text-slate-900 whitespace-nowrap">
                            {r.learnerName}
                            <div className="text-[11px] font-mono text-slate-400">{r.learnerId}</div>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-slate-600">{r.email}</td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500">
                            {r.idempotencyKey}
                          </td>
                          <td className="py-2.5 px-4">
                            <div className={`font-medium ${sm.colorClass}`}>{sm.label}</div>
                            {r.lastError && (
                              <div className="text-[11px] text-slate-500 mt-0.5 max-w-[220px] truncate">
                                {r.lastError}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Right: Workflow Controls + Approval History */}
          <div className="xl:col-span-5 space-y-6">
            <div className="bg-white border border-slate-200 p-6 space-y-4">
              <h3 className="text-sm font-semibold text-slate-900">การดำเนินการและควบคุมสถานะ</h3>
              <div className="text-xs text-slate-600 space-y-1">
                <div>ผู้สร้างแคมเปญ: <span className="font-medium text-slate-900">{cmp.createdByName}</span></div>
                {cmp.approvedByName && (
                  <div>
                    ผู้อนุมัติ: <span className="font-medium text-emerald-700">{cmp.approvedByName}</span>{' '}
                    ({cmp.approvedAt ? new Date(cmp.approvedAt).toLocaleString('th-TH') : ''})
                  </div>
                )}
                {cmp.rejectedReason && (
                  <div className="text-red-700">เหตุผลที่ไม่อนุมัติ: {cmp.rejectedReason}</div>
                )}
              </div>

              {/* Action for DRAFT / REJECTED: Submit for Review */}
              {['DRAFT', 'REJECTED'].includes(cmp.status) && (
                <div className="pt-3 border-t border-slate-100 space-y-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      runAction(
                        `/api/campaigns/${cmp.campaignId}/submit`,
                        { note: 'ตรวจสอบรายชื่อและเนื้อหาเบื้องต้นแล้ว ส่งให้ Admin พิจารณา' },
                        () => 'ส่งแคมเปญเข้าคิวตรวจสอบ (PENDING_REVIEW) เรียบร้อยแล้ว',
                      )
                    }
                    className="w-full py-2.5 px-4 text-xs font-medium text-white bg-[#0F4C5C] hover:bg-[#0B3945] flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    <Send className="w-3.5 h-3.5" />
                    ส่งเข้าคิวอนุมัติ (Submit for Review)
                  </button>
                </div>
              )}

              {/* Action for PENDING_REVIEW: Approve / Reject */}
              {cmp.status === 'PENDING_REVIEW' && (
                <div className="pt-3 border-t border-slate-100 space-y-3">
                  {!canApprove ? (
                    <div className="p-3 bg-slate-50 border border-slate-200 text-xs text-slate-600">
                      สิทธิ์ปัจจุบันของคุณ ({userRole}) ไม่สามารถอนุมัติแคมเปญได้ กรุณาสลับบทบาทเป็น Admin หรือ Super Admin
                    </div>
                  ) : (
                    <>
                      {isSelfCreated && (
                        <div className="p-3 bg-amber-50 border border-amber-200 text-xs text-amber-800 space-y-2">
                          <div className="flex items-start gap-2 font-medium">
                            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                            <span>
                              หลักการ Four-eyes: คุณเป็นผู้สร้างแคมเปญนี้เอง แนะนำสลับบทบาทเป็น Admin ท่านอื่นเพื่ออนุมัติ
                            </span>
                          </div>
                          {userRole === 'SUPER_ADMIN' && (
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={overrideFourEyes}
                                onChange={(e) => setOverrideFourEyes(e.target.checked)}
                              />
                              <span>ใช้ข้อยกเว้น Super Admin พร้อมบันทึกเหตุผลตามนโยบาย</span>
                            </label>
                          )}
                        </div>
                      )}

                      <textarea
                        rows={2}
                        placeholder="หมายเหตุการอนุมัติ (หรือเหตุผลตามนโยบายกรณีใช้ข้อยกเว้น)"
                        value={approvalReason}
                        onChange={(e) => setApprovalReason(e.target.value)}
                        className="w-full px-3 py-2 text-xs border border-slate-300"
                      />

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            runAction(
                              `/api/campaigns/${cmp.campaignId}/approve`,
                              { reason: approvalReason || undefined, overrideFourEyes },
                              (json) =>
                                json.decision === 'OVERRIDE_APPROVED'
                                  ? 'อนุมัติด้วยข้อยกเว้น Super Admin และบันทึกเหตุผลแล้ว'
                                  : 'อนุมัติและล็อกเวอร์ชันเรียบร้อยแล้ว พร้อมส่งออก',
                            )
                          }
                          className="flex-1 py-2.5 px-3 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          อนุมัติ & ล็อกเวอร์ชัน
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowRejectBox((v) => !v)}
                          className="py-2.5 px-3 text-xs font-medium text-red-700 border border-red-300 hover:bg-red-50 flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          ไม่อนุมัติ
                        </button>
                      </div>

                      {showRejectBox && (
                        <div className="space-y-2 pt-2">
                          <textarea
                            rows={2}
                            placeholder="ระบุเหตุผลในการไม่อนุมัติ (บังคับอย่างน้อย 5 ตัวอักษร)"
                            value={rejectReason}
                            onChange={(e) => setRejectReason(e.target.value)}
                            className="w-full px-3 py-2 text-xs border border-red-300"
                          />
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              runAction(
                                `/api/campaigns/${cmp.campaignId}/reject`,
                                { reason: rejectReason },
                                () => 'ปฏิเสธแคมเปญและบันทึกเหตุผลแล้ว',
                              )
                            }
                            className="w-full py-2 text-xs font-medium text-white bg-red-700 hover:bg-red-800 cursor-pointer"
                          >
                            ยืนยันไม่อนุมัติ
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* Action for APPROVED: Sandboxed Send Execution */}
              {cmp.status === 'APPROVED' && canApprove && (
                <div className="pt-3 border-t border-slate-100 space-y-3">
                  <div className="text-xs font-medium text-slate-800">จำลองการส่งออก (Sandbox Provider)</div>
                  <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={simulateTempFailure}
                      onChange={(e) => setSimulateTempFailure(e.target.checked)}
                    />
                    จำลอง Rate Limit ชั่วคราว 1 ราย (เพื่อทดสอบปุ่ม Retry + Idempotency)
                  </label>
                  <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={simulateBounce}
                      onChange={(e) => setSimulateBounce(e.target.checked)}
                    />
                    จำลอง Hard Bounce 1 ราย (จะถูกเพิ่มเข้า SuppressionList อัตโนมัติ)
                  </label>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      runAction(
                        `/api/campaigns/${cmp.campaignId}/send`,
                        { simulateTempFailure, simulateBounce },
                        (json) =>
                          `ดำเนินการส่งเสร็จสิ้น: สำเร็จ ${json.sentCount} · ล้มเหลว/ตีกลับ ${json.failedCount} · ข้าม/ระงับ ${json.skippedCount}`,
                      )
                    }
                    className="w-full py-2.5 px-4 text-xs font-medium text-white bg-[#0F4C5C] hover:bg-[#0B3945] flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    <Send className="w-3.5 h-3.5" />
                    เริ่มส่งออกตามคิว (Sandbox)
                  </button>
                </div>
              )}

              {/* Action for PARTIALLY_FAILED / FAILED: Retry Failed Only */}
              {['PARTIALLY_FAILED', 'FAILED'].includes(cmp.status) && canApprove && (
                <div className="pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      runAction(
                        `/api/campaigns/${cmp.campaignId}/retry`,
                        {},
                        (json) =>
                          `Retry เสร็จสิ้น: ส่งซ้ำสำเร็จ ${json.retriedSent} ราย · ข้ามผู้ที่สำเร็จแล้วด้วย Idempotency Key ${json.idempotentSkipped} ราย`,
                      )
                    }
                    className="w-full py-2.5 px-4 text-xs font-medium text-white bg-amber-700 hover:bg-amber-800 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    ส่งซ้ำเฉพาะรายการที่ล้มเหลว (Idempotent Retry)
                  </button>
                </div>
              )}

              {/* Test safety guard: trying to send unapproved campaign directly */}
              {!['APPROVED', 'QUEUED', 'SENT', 'CANCELLED'].includes(cmp.status) && (
                <div className="pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => runAction(`/api/campaigns/${cmp.campaignId}/send`, {})}
                    className="w-full py-2 px-3 text-xs text-slate-600 border border-dashed border-slate-300 hover:bg-slate-50 cursor-pointer"
                  >
                    ทดสอบส่งก่อนอนุมัติ (Backend ต้องปฏิเสธ 403)
                  </button>
                </div>
              )}

              {/* Cancel Unsent */}
              {!['SENT', 'CANCELLED'].includes(cmp.status) && canApprove && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    runAction(
                      `/api/campaigns/${cmp.campaignId}/cancel`,
                      { reason: 'ยกเลิกแคมเปญโดยผู้ดูแลระบบ' },
                      (json) => `ยกเลิกแคมเปญแล้ว หยุดรายการที่ยังไม่ส่ง ${json.stoppedCount} รายการ`,
                    )
                  }
                  className="w-full py-2 px-3 text-xs font-medium text-slate-600 hover:text-red-700 border border-slate-200 hover:border-red-200 flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Ban className="w-3.5 h-3.5" />
                  ยกเลิกแคมเปญ (หยุดเฉพาะที่ยังไม่ส่ง)
                </button>
              )}
            </div>

            {/* Pre-Send Checklist (10 items from Blueprint Appendix) */}
            <div className="bg-white border border-slate-200 p-6">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <CheckSquare className="w-4 h-4 text-[#0F4C5C]" />
                  Checklist ก่อนส่งอีเมล (10 ข้อ)
                </h3>
                <span className="text-xs font-mono text-slate-500 tabular-nums">
                  {checkedItems.filter(Boolean).length}/10
                </span>
              </div>
              <div className="space-y-2">
                {PRE_SEND_CHECKLIST.map((item, idx) => (
                  <label key={idx} className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checkedItems[idx]}
                      onChange={() =>
                        setCheckedItems((prev) => prev.map((v, i) => (i === idx ? !v : v)))
                      }
                      className="mt-0.5"
                    />
                    <span className={checkedItems[idx] ? 'line-through text-slate-400' : ''}>
                      {item}
                    </span>
                  </label>
                ))}
              </div>
            </div>

            {/* Approval Audit Timeline */}
            <div className="bg-white border border-slate-200 p-6">
              <h3 className="text-sm font-semibold text-slate-900 mb-3">ประวัติการอนุมัติ (Append-only)</h3>
              <div className="space-y-3">
                {detail.approvalLogs.map((log) => (
                  <div key={log.approvalId} className="pb-3 border-b border-slate-100 last:border-0 text-xs">
                    <div className="flex justify-between gap-2">
                      <span className="font-semibold text-slate-900">{log.decision}</span>
                      <span className="font-mono text-slate-500">v{log.campaignVersion}</span>
                    </div>
                    <div className="text-slate-600 mt-1">{log.reason}</div>
                    <div className="text-[11px] text-slate-400 mt-1 tabular-nums">
                      {log.approverName} ({log.approverRole}) ·{' '}
                      {new Date(log.timestamp).toLocaleString('th-TH')}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Create Campaign View
  if (showCreate) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold text-slate-900">สร้างแคมเปญอีเมลใหม่</h2>
            <p className="text-sm text-slate-600 mt-1">
              คัดกรองผู้รับตาม CourseID และสถานะลงทะเบียน ระบบจะตัดรายชื่อที่อยู่ใน SuppressionList อัตโนมัติ
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCreate(false)}
            className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 cursor-pointer"
          >
            กลับหน้ารายการ
          </button>
        </div>

        {feedback && (
          <div className="p-3 bg-red-50 border border-red-200 text-sm text-red-700">
            {feedback.text}
          </div>
        )}

        <form onSubmit={handleCreateCampaign} className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          <div className="xl:col-span-7 bg-white border border-slate-200 p-6 space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">ชื่อแคมเปญ</label>
              <input
                required
                value={createForm.name}
                onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
                placeholder="เช่น แจ้งเตือนก่อนอบรม 3 วัน — AI Productivity รุ่นที่ 5"
                className="w-full px-3 py-2 text-sm border border-slate-300"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">วัตถุประสงค์</label>
              <input
                value={createForm.objective}
                onChange={(e) => setCreateForm({ ...createForm, objective: e.target.value })}
                placeholder="ระบุเหตุผลที่จำเป็นต่อการสื่อสารหลักสูตร"
                className="w-full px-3 py-2 text-sm border border-slate-300"
              />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">หลักสูตร (CourseID)</label>
                <select
                  value={createForm.courseId}
                  onChange={(e) => setCreateForm({ ...createForm, courseId: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 bg-white"
                >
                  {courses.map((c) => (
                    <option key={c.courseId} value={c.courseId}>
                      {c.courseId} — {c.courseName}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">แม่แบบอีเมล</label>
                <select
                  value={createForm.templateId}
                  onChange={(e) => {
                    const tpl = templates.find((t) => t.templateId === e.target.value);
                    setCreateForm({
                      ...createForm,
                      templateId: e.target.value,
                      subjectSnapshot: tpl?.subject || createForm.subjectSnapshot,
                      bodySnapshot: tpl?.body || createForm.bodySnapshot,
                    });
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 bg-white"
                >
                  {templates.map((t) => (
                    <option key={t.templateId} value={t.templateId}>
                      {t.name} (v{t.version})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-2">
                กรองสถานะการลงทะเบียน
              </label>
              <div className="flex flex-wrap gap-3 text-xs">
                {Object.entries(ENROLLMENT_STATUS_LABELS).map(([k, label]) => (
                  <label key={k} className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={createForm.enrollmentStatuses.includes(k)}
                      onChange={() =>
                        toggleEnrollmentStatus(createForm.enrollmentStatuses, k, (next) =>
                          setCreateForm({ ...createForm, enrollmentStatuses: next }),
                        )
                      }
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">หัวเรื่องอีเมล</label>
              <input
                required
                value={createForm.subjectSnapshot}
                onChange={(e) => setCreateForm({ ...createForm, subjectSnapshot: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">เนื้อหาอีเมล</label>
              <textarea
                required
                rows={7}
                value={createForm.bodySnapshot}
                onChange={(e) => setCreateForm({ ...createForm, bodySnapshot: e.target.value })}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">ชื่อไฟล์แนบ (ถ้ามี)</label>
              <input
                value={createForm.attachmentName}
                onChange={(e) => setCreateForm({ ...createForm, attachmentName: e.target.value })}
                placeholder="เช่น กำหนดการอบรม.pdf"
                className="w-full px-3 py-2 text-sm border border-slate-300"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] hover:bg-[#0B3945] cursor-pointer disabled:opacity-60"
              >
                {busy ? 'กำลังสร้าง...' : 'บันทึกเป็นฉบับร่าง (DRAFT)'}
              </button>
            </div>
          </div>

          <div className="xl:col-span-5 bg-white border border-slate-200 p-6 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">สรุปรายชื่อผู้รับที่จะถูก Snapshot</h3>
            {!previewSnapshot ? (
              <div className="text-xs text-slate-500">เลือกหลักสูตรและสถานะการลงทะเบียนเพื่อดูจำนวนผู้รับ</div>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-3 gap-2 text-center border border-slate-200 divide-x divide-slate-200 py-3">
                  <div>
                    <div className="text-xl font-semibold text-emerald-700 font-mono tabular-nums">
                      {previewSnapshot.eligible.length}
                    </div>
                    <div className="text-[11px] text-slate-500">ส่งได้</div>
                  </div>
                  <div>
                    <div className="text-xl font-semibold text-red-700 font-mono tabular-nums">
                      {previewSnapshot.suppressed.length}
                    </div>
                    <div className="text-[11px] text-slate-500">ถูกระงับ</div>
                  </div>
                  <div>
                    <div className="text-xl font-semibold text-amber-700 font-mono tabular-nums">
                      {previewSnapshot.duplicates.length}
                    </div>
                    <div className="text-[11px] text-slate-500">อีเมลซ้ำ</div>
                  </div>
                </div>

                <div>
                  <div className="text-xs font-medium text-slate-700 mb-2">ผู้รับที่มีสิทธิ์ส่ง</div>
                  <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto text-xs">
                    {previewSnapshot.eligible.map((r) => (
                      <div key={r.learnerId} className="py-1.5 flex justify-between gap-2">
                        <span className="font-medium text-slate-800">{r.learnerName}</span>
                        <span className="font-mono text-slate-500 truncate">{r.email}</span>
                      </div>
                    ))}
                  </div>
                </div>

                {previewSnapshot.suppressed.length > 0 && (
                  <div>
                    <div className="text-xs font-medium text-red-700 mb-2">
                      ตัดออกอัตโนมัติ (SuppressionList)
                    </div>
                    <div className="divide-y divide-slate-100 text-xs">
                      {previewSnapshot.suppressed.map((s) => (
                        <div key={s.learnerId} className="py-1.5">
                          <div className="font-medium text-slate-700">{s.learnerName}</div>
                          <div className="text-[11px] text-red-600">{s.email} · {s.reason}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </form>
      </div>
    );
  }

  // List View
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">แคมเปญอีเมลและการอนุมัติก่อนส่ง</h2>
          <p className="text-sm text-slate-600 mt-1">
            ห้ามส่งออกหากไม่อยู่ในสถานะ APPROVED · การแก้ไขหลังอนุมัติจะยกเลิกสิทธิ์เดิมและเพิ่มเวอร์ชันใหม่
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setFeedback(null);
            setShowCreate(true);
          }}
          className="px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] hover:bg-[#0B3945] flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          สร้างแคมเปญใหม่
        </button>
      </div>

      {/* Interactive Status Filter Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 w-fit">
        {[
          { key: 'ALL', label: 'ทั้งหมด' },
          { key: 'DRAFT', label: 'ฉบับร่าง' },
          { key: 'PENDING_REVIEW', label: 'รออนุมัติ' },
          { key: 'APPROVED', label: 'อนุมัติแล้ว' },
          { key: 'PARTIALLY_FAILED', label: 'ส่งบางส่วน' },
          { key: 'SENT', label: 'ส่งครบแล้ว' },
        ].map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setStatusFilter(tab.key)}
            className={`px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
              statusFilter === tab.key
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="bg-white border border-slate-200 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-slate-500 border-b border-slate-200 bg-slate-50/70">
              <th className="py-3 px-5 font-medium">รหัส / เวอร์ชัน</th>
              <th className="py-3 px-4 font-medium">ชื่อแคมเปญ / หลักสูตร</th>
              <th className="py-3 px-4 font-medium">ผู้รับ (ส่งได้/ระงับ)</th>
              <th className="py-3 px-4 font-medium">ผลการส่ง</th>
              <th className="py-3 px-4 font-medium">สถานะ</th>
              <th className="py-3 px-5 font-medium text-right">การจัดการ</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={6} className="py-10 text-center text-slate-500">
                  กำลังโหลดรายการแคมเปญ...
                </td>
              </tr>
            ) : filteredCampaigns.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-10 text-center text-slate-500">
                  ไม่พบแคมเปญในสถานะที่เลือก
                </td>
              </tr>
            ) : (
              filteredCampaigns.map((cmp) => {
                const meta = CAMPAIGN_STATUS_META[cmp.status];
                return (
                  <tr key={cmp.campaignId} className="hover:bg-slate-50/70">
                    <td className="py-3.5 px-5 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                      {cmp.campaignId} · v{cmp.version}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="font-medium text-slate-900">{cmp.name}</div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {cmp.courseId} · สร้างโดย {cmp.createdByName}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                      {cmp.recipientCount} / {cmp.skippedCount}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      สำเร็จ {cmp.sentCount} · ล้มเหลว {cmp.failedCount}
                    </td>
                    <td className="py-3.5 px-4 text-xs font-medium whitespace-nowrap">
                      <span className={meta.colorClass}>{meta.label}</span>
                    </td>
                    <td className="py-3.5 px-5 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setSelectedId(cmp.campaignId)}
                        className="px-3 py-1.5 text-xs font-medium text-[#0F4C5C] border border-[#0F4C5C]/30 hover:bg-[#ECF4F6] cursor-pointer"
                      >
                        เปิดรายละเอียด
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
