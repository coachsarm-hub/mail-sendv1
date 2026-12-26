import { useEffect, useState } from 'react';
import { ArrowRight, ExternalLink, RefreshCw } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import {
  CAMPAIGN_STATUS_META,
  DEFAULT_GOOGLE_SHEET_URL,
  type CampaignStatus,
} from '../lib/shared-types.ts';

interface DashboardData {
  summary: {
    totalCourses: number;
    totalLearners: number;
    totalCampaigns: number;
    pendingReviewCount: number;
    partiallyFailedCount: number;
    inboundNewCount: number;
    suppressedCount: number;
    totalSent: number;
    totalFailed: number;
    deliveryRate: number;
    approvalComplianceRate: number;
    duplicatePreventionRate: number;
  };
  pendingCampaigns: Array<{
    campaignId: string;
    name: string;
    courseId: string;
    version: number;
    status: CampaignStatus;
    recipientCount: number;
    createdByName: string;
    updatedAt: string;
  }>;
  recentApprovals: Array<{
    approvalId: number;
    campaignId: string;
    campaignVersion: number;
    approverName: string;
    approverRole: string;
    decision: string;
    reason: string;
    timestamp: string;
  }>;
  googleSheetsConfig: {
    sheetUrl?: string;
    lastExportedAt?: string | null;
    lastExportedTable?: string;
  } | null;
}

const DECISION_LABELS: Record<string, string> = {
  SUBMITTED: 'ส่งเข้าคิวตรวจ',
  APPROVED: 'อนุมัติแล้ว',
  OVERRIDE_APPROVED: 'อนุมัติ (ข้อยกเว้น)',
  REJECTED: 'ไม่อนุมัติ',
  REVOKED_FOR_EDIT: 'ยกเลิกอนุมัติเพราะแก้ไข',
  CANCELLED: 'ยกเลิกแคมเปญ',
};

interface Props {
  onNavigate: (tab: string, campaignId?: string) => void;
}

export function OverviewView({ onNavigate }: Props) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch('/api/dashboard');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'โหลดข้อมูลไม่สำเร็จ');
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'เกิดข้อผิดพลาด');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 bg-white border border-slate-200" />
          ))}
        </div>
        <div className="h-64 bg-white border border-slate-200" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="p-6 bg-white border border-red-200 text-sm text-red-700">
        {error || 'ไม่พบข้อมูลภาพรวม'}
      </div>
    );
  }

  const s = data.summary;
  const sheetUrl = data.googleSheetsConfig?.sheetUrl || DEFAULT_GOOGLE_SHEET_URL;

  return (
    <div className="space-y-8">
      {/* Header action strip */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">ภาพรวมการดำเนินงานและตัวชี้วัด KPI</h2>
          <p className="text-sm text-slate-600 mt-1">
            ข้อมูลจริงจากฐานข้อมูล Cloud SQL (โหมด Sandbox Simulation) เทียบกับเกณฑ์ตรวจรับใน System Blueprint
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 flex items-center gap-2 whitespace-nowrap cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          รีเฟรชข้อมูล
        </button>
      </div>

      {/* 4 Primary KPI Metrics */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 p-5">
          <div className="text-xs text-slate-500">แคมเปญรออนุมัติ</div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-3xl font-semibold text-slate-900 font-mono tabular-nums">
              {s.pendingReviewCount}
            </span>
            <button
              type="button"
              onClick={() => onNavigate('campaigns')}
              className="text-xs font-medium text-[#0F4C5C] hover:underline whitespace-nowrap cursor-pointer"
            >
              ไปตรวจอนุมัติ
            </button>
          </div>
          <div className="mt-3 text-xs text-slate-500 tabular-nums">
            ทั้งหมด {s.totalCampaigns} แคมเปญ · ส่งสำเร็จบางส่วน {s.partiallyFailedCount}
          </div>
        </div>

        <div className="bg-white border border-slate-200 p-5">
          <div className="text-xs text-slate-500">อีเมลผ่านการอนุมัติก่อนส่ง (KPI: 100%)</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-3xl font-semibold text-emerald-700 font-mono tabular-nums">
              {s.approvalComplianceRate}%
            </span>
          </div>
          <div className="mt-3 text-xs text-slate-500 tabular-nums">
            ป้องกันส่งซ้ำ (Idempotency) {s.duplicatePreventionRate}%
          </div>
        </div>

        <div className="bg-white border border-slate-200 p-5">
          <div className="text-xs text-slate-500">อัตราการส่งออกสำเร็จ (KPI: ≥ 98%)</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span
              className={`text-3xl font-semibold font-mono tabular-nums ${
                s.deliveryRate >= 98 ? 'text-emerald-700' : 'text-amber-700'
              }`}
            >
              {s.deliveryRate}%
            </span>
          </div>
          <div className="mt-3 text-xs text-slate-500 tabular-nums">
            ส่งสำเร็จ {s.totalSent} · ล้มเหลว/ตีกลับ {s.totalFailed}
          </div>
        </div>

        <div className="bg-white border border-slate-200 p-5">
          <div className="text-xs text-slate-500">อีเมลขาเข้ารอเจ้าหน้าที่ยืนยัน</div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-3xl font-semibold text-slate-900 font-mono tabular-nums">
              {s.inboundNewCount}
            </span>
            <button
              type="button"
              onClick={() => onNavigate('inbound')}
              className="text-xs font-medium text-[#0F4C5C] hover:underline whitespace-nowrap cursor-pointer"
            >
              เปิดกล่องขาเข้า
            </button>
          </div>
          <div className="mt-3 text-xs text-slate-500 tabular-nums">
            ผู้เรียน {s.totalLearners} คน · ระงับส่ง {s.suppressedCount} อีเมล
          </div>
        </div>
      </div>

      {/* Main 2-column operational panels */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 bg-white border border-slate-200">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">คิวแคมเปญรอตรวจสอบและอนุมัติ</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                ตรวจสอบรายชื่อผู้รับ เนื้อหา และความเสี่ยงก่อนกดอนุมัติ
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('campaigns')}
              className="text-xs font-medium text-[#0F4C5C] hover:underline flex items-center gap-1 whitespace-nowrap cursor-pointer"
            >
              ดูทั้งหมด <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {data.pendingCampaigns.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              ไม่มีแคมเปญรอตรวจสอบในขณะนี้
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {data.pendingCampaigns.map((cmp) => {
                const meta = CAMPAIGN_STATUS_META[cmp.status];
                return (
                  <div
                    key={cmp.campaignId}
                    className="px-6 py-4 flex flex-wrap items-center justify-between gap-4 hover:bg-slate-50 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-xs text-slate-500 font-mono tabular-nums">
                        {cmp.campaignId} · v{cmp.version} · {cmp.courseId}
                      </div>
                      <div className="text-sm font-medium text-slate-900 mt-0.5 truncate">
                        {cmp.name}
                      </div>
                      <div className="text-xs text-slate-500 mt-1">
                        ผู้สร้าง: {cmp.createdByName} · ผู้รับ {cmp.recipientCount} คน ·{' '}
                        <span className={meta.colorClass}>{meta.label}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onNavigate('campaigns', cmp.campaignId)}
                      className="px-3.5 py-2 text-xs font-medium text-white bg-[#0F4C5C] hover:bg-[#0B3945] whitespace-nowrap cursor-pointer"
                    >
                      เปิดตรวจสอบ
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="xl:col-span-5 bg-white border border-slate-200">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">ประวัติการอนุมัติล่าสุด (Append-only)</h3>
              <p className="text-xs text-slate-500 mt-0.5">บันทึกทุกการเปลี่ยนสถานะเพื่อตรวจสอบย้อนหลัง</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="text-xs font-medium text-[#0F4C5C] hover:underline whitespace-nowrap cursor-pointer"
            >
              ดูรายงาน
            </button>
          </div>
          {data.recentApprovals.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">ยังไม่มีประวัติการอนุมัติ</div>
          ) : (
            <div className="divide-y divide-slate-100">
              {data.recentApprovals.map((log) => (
                <div key={log.approvalId} className="px-6 py-3.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono text-slate-600 tabular-nums">
                      {log.campaignId} · v{log.campaignVersion}
                    </span>
                    <span className="font-medium text-slate-900">
                      {DECISION_LABELS[log.decision] || log.decision}
                    </span>
                  </div>
                  <div className="text-xs text-slate-600 mt-1">{log.reason}</div>
                  <div className="text-[11px] text-slate-400 mt-1 tabular-nums">
                    {log.approverName} ({log.approverRole}) ·{' '}
                    {new Date(log.timestamp).toLocaleString('th-TH')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Google Sheets one-way reporting strip */}
      <div className="bg-white border border-slate-200 px-6 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="text-sm">
          <div className="font-medium text-slate-900">การส่งออกรายงานไปยัง Google Sheets (One-way Sync)</div>
          <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
            {data.googleSheetsConfig?.lastExportedAt
              ? `ส่งออกล่าสุด: ${new Date(data.googleSheetsConfig.lastExportedAt).toLocaleString('th-TH')} (${data.googleSheetsConfig.lastExportedTable})`
              : 'ยังไม่มีประวัติการส่งออก CSV — ระบบแยกฐานข้อมูลหลักออกจาก Google Sheets ตาม Blueprint'}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
          >
            หน้าส่งออกรายงาน
          </button>
          <a
            href={sheetUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="px-3.5 py-2 text-xs font-medium text-[#0F4C5C] border border-[#0F4C5C]/30 hover:bg-[#ECF4F6] flex items-center gap-1.5 whitespace-nowrap"
          >
            เปิด Google Sheet <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      </div>
    </div>
  );
}
