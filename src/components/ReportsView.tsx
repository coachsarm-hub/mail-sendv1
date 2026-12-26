import { useEffect, useState } from 'react';
import { Download, ExternalLink, Plus } from 'lucide-react';
import { auth, authFetch } from '../lib/firebase.ts';
import { DEFAULT_GOOGLE_SHEET_URL, type UserRole } from '../lib/shared-types.ts';

interface ApprovalLog {
  approvalId: number;
  campaignId: string;
  campaignVersion: number;
  approverName: string;
  approverRole: string;
  decision: string;
  reason: string;
  recipientSnapshotCount: number;
  timestamp: string;
}

interface EmailLog {
  logId: number;
  campaignId: string;
  campaignVersion: number;
  learnerId: string;
  email: string;
  idempotencyKey: string;
  eventType: string;
  providerMessageId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  retryCount: number;
  timestamp: string;
}

interface AuditLog {
  auditId: number;
  actorName: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  source: string;
  timestamp: string;
}

interface SuppressionItem {
  email: string;
  reason: string;
  source: string;
  note: string;
  createdAt: string;
}

const EXPORT_TABLES = [
  { key: 'campaigns', label: 'Campaigns', desc: 'สรุปแคมเปญ เวอร์ชัน สถานะ และผู้อนุมัติ' },
  { key: 'approval_logs', label: 'ApprovalLogs', desc: 'ประวัติการอนุมัติ ปฏิเสธ และยกเลิก (append-only)' },
  { key: 'email_recipients', label: 'EmailRecipients', desc: 'Snapshot ผู้รับพร้อม Idempotency Key' },
  { key: 'email_logs', label: 'EmailLogs', desc: 'ผลตอบรับจากผู้ให้บริการและประวัติการ Retry' },
  { key: 'learners', label: 'Learners', desc: 'รายชื่อผู้เรียนและสถานะบัญชี' },
  { key: 'inbound_emails', label: 'InboundEmails', desc: 'อีเมลขาเข้าและผลจัดหมวดหมู่ AI' },
  { key: 'suppression_list', label: 'SuppressionList', desc: 'อีเมลตีกลับถาวรและคำขอหยุดรับ' },
];

export function ReportsView({ userRole }: { userRole: UserRole }) {
  const [tab, setTab] = useState<'approvals' | 'emails' | 'audits' | 'suppression' | 'export'>('export');
  const [approvals, setApprovals] = useState<ApprovalLog[]>([]);
  const [emailLogs, setEmailLogs] = useState<EmailLog[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [suppression, setSuppression] = useState<SuppressionItem[]>([]);
  const [sheetUrl, setSheetUrl] = useState(DEFAULT_GOOGLE_SHEET_URL);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [newSup, setNewSup] = useState({ email: '', reason: 'OPT_OUT', note: '' });

  const canExport = userRole === 'SUPER_ADMIN' || userRole === 'ADMIN';

  const load = async () => {
    const [logsRes, supRes] = await Promise.all([
      authFetch('/api/logs'),
      authFetch('/api/suppression'),
    ]);
    const logsJson = await logsRes.json();
    const supJson = await supRes.json();
    if (logsRes.ok) {
      setApprovals(logsJson.approvalLogs || []);
      setEmailLogs(logsJson.emailLogs || []);
      setAuditLogs(logsJson.auditLogs || []);
    }
    if (supRes.ok) setSuppression(supJson.items || []);

    if (canExport) {
      const stRes = await authFetch('/api/settings');
      if (stRes.ok) {
        const stJson = await stRes.json();
        const url = stJson.settings?.google_sheets_config?.sheetUrl;
        if (typeof url === 'string' && url) setSheetUrl(url);
      }
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleDownloadCsv = async (tableKey: string) => {
    setMsg(null);
    try {
      const res = await authFetch(`/api/export/${tableKey}`);
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'ดาวน์โหลดไม่สำเร็จ');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${tableKey}_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setMsg({ type: 'ok', text: `ส่งออกไฟล์ ${tableKey}.csv (UTF-8 สำหรับ Google Sheets/Excel) เรียบร้อยแล้ว` });
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof Error ? err.message : 'เกิดข้อผิดพลาด' });
    }
  };

  const handleAddSuppression = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    const res = await authFetch('/api/suppression', {
      method: 'POST',
      body: JSON.stringify(newSup),
    });
    const json = await res.json();
    if (res.ok) {
      setNewSup({ email: '', reason: 'OPT_OUT', note: '' });
      setMsg({ type: 'ok', text: 'เพิ่มอีเมลเข้า SuppressionList เรียบร้อยแล้ว' });
      load();
    } else {
      setMsg({ type: 'err', text: json.error || 'เพิ่มไม่สำเร็จ' });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">รายงาน ประวัติการทำงาน และส่งออก Google Sheets</h2>
          <p className="text-sm text-slate-600 mt-1">
            เก็บประวัติแบบ append-only ใน Cloud SQL และส่งออกแบบ One-way CSV ไปนำเข้า Google Sheets
          </p>
        </div>
        <a
          href={sheetUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="px-3.5 py-2 text-xs font-medium text-[#0F4C5C] bg-white border border-[#0F4C5C]/30 hover:bg-[#ECF4F6] flex items-center gap-1.5 whitespace-nowrap"
        >
          เปิด Google Sheet โครงการ <ExternalLink className="w-3.5 h-3.5" />
        </a>
      </div>

      {msg && (
        <div
          className={`p-3 text-xs border ${
            msg.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {msg.text}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 w-fit">
        {[
          { key: 'export', label: 'ส่งออก Google Sheets' },
          { key: 'approvals', label: `ApprovalLogs (${approvals.length})` },
          { key: 'emails', label: `EmailLogs (${emailLogs.length})` },
          { key: 'audits', label: `AuditLogs (${auditLogs.length})` },
          { key: 'suppression', label: `SuppressionList (${suppression.length})` },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key as typeof tab)}
            className={`px-3 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer ${
              tab === t.key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'export' && (
        <div className="bg-white border border-slate-200 divide-y divide-slate-100">
          {!canExport && (
            <div className="p-4 bg-amber-50 text-xs text-amber-800">
              ตามนโยบาย PDPA เฉพาะสิทธิ์ Admin และ Super Admin เท่านั้นที่ส่งออกข้อมูลส่วนบุคคลเป็น CSV ได้
            </div>
          )}
          {EXPORT_TABLES.map((t) => (
            <div key={t.key} className="px-6 py-4 flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-sm font-semibold text-slate-900 font-mono">{t.label}</div>
                <div className="text-xs text-slate-500 mt-0.5">{t.desc}</div>
              </div>
              <button
                type="button"
                disabled={!canExport}
                onClick={() => handleDownloadCsv(t.key)}
                className="px-3.5 py-2 text-xs font-medium text-white bg-[#0F4C5C] hover:bg-[#0B3945] flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                <Download className="w-3.5 h-3.5" />
                ดาวน์โหลด CSV
              </button>
            </div>
          ))}
        </div>
      )}

      {tab === 'approvals' && (
        <div className="bg-white border border-slate-200 overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-200 bg-slate-50/70">
                <th className="py-3 px-4 font-medium">เวลา</th>
                <th className="py-3 px-4 font-medium">แคมเปญ</th>
                <th className="py-3 px-4 font-medium">การตัดสินใจ</th>
                <th className="py-3 px-4 font-medium">ผู้ดำเนินการ</th>
                <th className="py-3 px-4 font-medium">เหตุผล</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {approvals.map((a) => (
                <tr key={a.approvalId}>
                  <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap tabular-nums">
                    {new Date(a.timestamp).toLocaleString('th-TH')}
                  </td>
                  <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                    {a.campaignId} · v{a.campaignVersion}
                  </td>
                  <td className="py-2.5 px-4 font-medium text-slate-900 whitespace-nowrap">{a.decision}</td>
                  <td className="py-2.5 px-4 whitespace-nowrap">
                    {a.approverName} ({a.approverRole})
                  </td>
                  <td className="py-2.5 px-4 text-slate-600">{a.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'emails' && (
        <div className="bg-white border border-slate-200 overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-200 bg-slate-50/70">
                <th className="py-3 px-4 font-medium">เวลา</th>
                <th className="py-3 px-4 font-medium">เหตุการณ์</th>
                <th className="py-3 px-4 font-medium">อีเมล</th>
                <th className="py-3 px-4 font-medium">Idempotency Key</th>
                <th className="py-3 px-4 font-medium">รายละเอียด / Error</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {emailLogs.map((l) => (
                <tr key={l.logId}>
                  <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap tabular-nums">
                    {new Date(l.timestamp).toLocaleString('th-TH')}
                  </td>
                  <td
                    className={`py-2.5 px-4 font-mono font-medium whitespace-nowrap ${
                      l.eventType === 'SENT'
                        ? 'text-emerald-700'
                        : l.eventType === 'RETRY_SKIPPED_IDEMPOTENT'
                          ? 'text-sky-700'
                          : l.eventType === 'FAILED' || l.eventType === 'BOUNCED'
                            ? 'text-red-700'
                            : 'text-slate-600'
                    }`}
                  >
                    {l.eventType}
                  </td>
                  <td className="py-2.5 px-4 font-mono">{l.email}</td>
                  <td className="py-2.5 px-4 font-mono text-slate-500">{l.idempotencyKey}</td>
                  <td className="py-2.5 px-4 text-slate-600">
                    {l.errorMessage || l.providerMessageId || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'audits' && (
        <div className="bg-white border border-slate-200 overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-200 bg-slate-50/70">
                <th className="py-3 px-4 font-medium">เวลา</th>
                <th className="py-3 px-4 font-medium">ผู้กระทำ</th>
                <th className="py-3 px-4 font-medium">การกระทำ</th>
                <th className="py-3 px-4 font-medium">เป้าหมาย</th>
                <th className="py-3 px-4 font-medium">แหล่งที่มา</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {auditLogs.map((a) => (
                <tr key={a.auditId}>
                  <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap tabular-nums">
                    {new Date(a.timestamp).toLocaleString('th-TH')}
                  </td>
                  <td className="py-2.5 px-4 whitespace-nowrap">
                    {a.actorName} ({a.actorRole})
                  </td>
                  <td className="py-2.5 px-4 font-mono text-slate-800">{a.action}</td>
                  <td className="py-2.5 px-4 font-mono text-slate-600">
                    {a.entityType}:{a.entityId}
                  </td>
                  <td className="py-2.5 px-4 font-mono text-slate-500">{a.source}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'suppression' && (
        <div className="space-y-4">
          {canExport && (
            <form onSubmit={handleAddSuppression} className="bg-white border border-slate-200 p-4 flex flex-wrap gap-3 items-end">
              <div className="flex-1 min-w-[200px]">
                <label className="block text-[11px] text-slate-500 mb-1">อีเมล</label>
                <input
                  required
                  type="email"
                  value={newSup.email}
                  onChange={(e) => setNewSup({ ...newSup, email: e.target.value })}
                  placeholder="learner@example.com"
                  className="w-full px-3 py-1.5 text-xs border border-slate-300"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">เหตุผล</label>
                <select
                  value={newSup.reason}
                  onChange={(e) => setNewSup({ ...newSup, reason: e.target.value })}
                  className="px-3 py-1.5 text-xs border border-slate-300 bg-white"
                >
                  <option value="OPT_OUT">OPT_OUT (ขอหยุดรับ)</option>
                  <option value="HARD_BOUNCE">HARD_BOUNCE (ตีกลับถาวร)</option>
                  <option value="SUSPENDED">SUSPENDED (ระงับบัญชี)</option>
                  <option value="POLICY_BLOCK">POLICY_BLOCK (ตามนโยบาย)</option>
                </select>
              </div>
              <div className="flex-1 min-w-[180px]">
                <label className="block text-[11px] text-slate-500 mb-1">หมายเหตุ</label>
                <input
                  value={newSup.note}
                  onChange={(e) => setNewSup({ ...newSup, note: e.target.value })}
                  placeholder="รายละเอียดเพิ่มเติม"
                  className="w-full px-3 py-1.5 text-xs border border-slate-300"
                />
              </div>
              <button
                type="submit"
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F4C5C] hover:bg-[#0B3945] flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                เพิ่มรายการ
              </button>
            </form>
          )}
          <div className="bg-white border border-slate-200 overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-200 bg-slate-50/70">
                  <th className="py-3 px-4 font-medium">อีเมล</th>
                  <th className="py-3 px-4 font-medium">สาเหตุ</th>
                  <th className="py-3 px-4 font-medium">แหล่งที่มา</th>
                  <th className="py-3 px-4 font-medium">หมายเหตุ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {suppression.map((s) => (
                  <tr key={s.email}>
                    <td className="py-2.5 px-4 font-mono text-slate-900">{s.email}</td>
                    <td className="py-2.5 px-4 font-mono text-red-700 font-medium">{s.reason}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-500">{s.source}</td>
                    <td className="py-2.5 px-4 text-slate-600">{s.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
