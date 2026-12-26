import { useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  LayoutDashboard,
  Mail,
  Users,
  FileText,
  Inbox,
  FileSpreadsheet,
  Shield,
  GraduationCap,
  LogOut,
  Menu,
  X,
} from 'lucide-react';
import { auth, authFetch, logOut } from './lib/firebase.ts';
import { ROLE_SHORT_LABELS, type UserRole } from './lib/shared-types.ts';
import { SignInScreen } from './components/SignInScreen.tsx';
import { OverviewView } from './components/OverviewView.tsx';
import { CampaignsView } from './components/CampaignsView.tsx';
import { LearnersView } from './components/LearnersView.tsx';
import { TemplatesView } from './components/TemplatesView.tsx';
import { InboundView } from './components/InboundView.tsx';
import { ReportsView } from './components/ReportsView.tsx';
import { UsersView } from './components/UsersView.tsx';
import { LearnerPortalView } from './components/LearnerPortalView.tsx';

interface Actor {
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

interface PersonaOption {
  id: number;
  uid: string;
  name: string;
  email: string;
  role: UserRole;
  isSandboxPersona: boolean;
}

type NavKey =
  | 'overview'
  | 'campaigns'
  | 'learners'
  | 'templates'
  | 'inbound'
  | 'reports'
  | 'users'
  | 'learner-portal';

const NAV_ITEMS: Array<{
  key: NavKey;
  label: string;
  icon: typeof LayoutDashboard;
  roles: UserRole[];
}> = [
  { key: 'overview', label: 'ภาพรวม & KPI', icon: LayoutDashboard, roles: ['SUPER_ADMIN', 'ADMIN', 'STAFF'] },
  { key: 'campaigns', label: 'แคมเปญ & อนุมัติ', icon: Mail, roles: ['SUPER_ADMIN', 'ADMIN', 'STAFF'] },
  { key: 'learners', label: 'ผู้เรียน & หลักสูตร', icon: Users, roles: ['SUPER_ADMIN', 'ADMIN', 'STAFF'] },
  { key: 'templates', label: 'แม่แบบอีเมล', icon: FileText, roles: ['SUPER_ADMIN', 'ADMIN', 'STAFF'] },
  { key: 'inbound', label: 'กล่องขาเข้า & AI', icon: Inbox, roles: ['SUPER_ADMIN', 'ADMIN', 'STAFF'] },
  { key: 'reports', label: 'รายงาน & ประวัติ', icon: FileSpreadsheet, roles: ['SUPER_ADMIN', 'ADMIN', 'STAFF'] },
  { key: 'users', label: 'สิทธิ์ & ผู้ใช้งาน', icon: Shield, roles: ['SUPER_ADMIN', 'ADMIN'] },
  { key: 'learner-portal', label: 'พอร์ทัลผู้เรียน', icon: GraduationCap, roles: ['SUPER_ADMIN', 'ADMIN', 'LEARNER'] },
];

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [actor, setActor] = useState<Actor | null>(null);
  const [personas, setPersonas] = useState<PersonaOption[]>([]);
  const [activeTab, setActiveTab] = useState<NavKey>('overview');
  const [deepLinkCampaignId, setDeepLinkCampaignId] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);

  const loadMe = async () => {
    setBootError(null);
    try {
      const res = await authFetch('/api/me');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'ไม่สามารถตรวจสอบบัญชีได้');
      setActor(json.actor);
      setPersonas(json.personas || []);
      if (json.actor.role === 'LEARNER') {
        setActiveTab('learner-portal');
      } else if (activeTab === 'learner-portal' && json.actor.role === 'STAFF') {
        setActiveTab('overview');
      }
    } catch (err) {
      setBootError(err instanceof Error ? err.message : 'เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
    }
  };

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setSignedIn(Boolean(user));
      setAuthReady(true);
      if (user) {
        loadMe();
      } else {
        setActor(null);
        setPersonas([]);
      }
    });
    return () => unsub();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSwitchPersona = async (personaId: number) => {
    const res = await authFetch('/api/me/switch-persona', {
      method: 'POST',
      body: JSON.stringify({ personaId }),
    });
    if (res.ok) {
      await loadMe();
    }
  };

  const handleNavigate = (tab: string, campaignId?: string) => {
    setActiveTab(tab as NavKey);
    if (campaignId) setDeepLinkCampaignId(campaignId);
    setMobileMenuOpen(false);
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F6F7F9] flex items-center justify-center text-sm text-slate-500">
        กำลังตรวจสอบสถานะการเข้าสู่ระบบ...
      </div>
    );
  }

  if (!signedIn) {
    return <SignInScreen />;
  }

  if (bootError) {
    return (
      <div className="min-h-screen bg-[#F6F7F9] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-red-200 p-6 space-y-4">
          <div className="text-sm font-semibold text-red-700">ไม่สามารถโหลดระบบได้</div>
          <div className="text-xs text-slate-600">{bootError}</div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={loadMe}
              className="px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] cursor-pointer"
            >
              ลองใหม่อีกครั้ง
            </button>
            <button
              type="button"
              onClick={() => logOut()}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 cursor-pointer"
            >
              ออกจากระบบ
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!actor) {
    return (
      <div className="min-h-screen bg-[#F6F7F9] flex items-center justify-center text-sm text-slate-500">
        กำลังเตรียมข้อมูลและฐานข้อมูล Cloud SQL...
      </div>
    );
  }

  const visibleNav = NAV_ITEMS.filter((item) => item.roles.includes(actor.role));
  const activeNavLabel = NAV_ITEMS.find((n) => n.key === activeTab)?.label || '';

  return (
    <div className="min-h-screen bg-[#F6F7F9] flex">
      {/* Mobile Drawer Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 bg-black/30 z-30 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Left Sidebar (248px) */}
      <aside
        className={`fixed lg:sticky top-0 left-0 z-40 h-screen w-[248px] shrink-0 bg-white border-r border-slate-200 flex flex-col justify-between transition-transform lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="h-16 px-6 flex items-center justify-between border-b border-slate-200">
            <span className="text-lg font-bold tracking-tight text-[#0F4C5C] whitespace-nowrap">
              MailFlow EDU
            </span>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="lg:hidden p-1 text-slate-500 cursor-pointer"
              aria-label="ปิดเมนู"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <nav className="p-3 space-y-1">
            {visibleNav.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => handleNavigate(item.key)}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    isActive
                      ? 'bg-[#ECF4F6] text-[#0F4C5C]'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-4 border-t border-slate-200 space-y-3">
          <div className="text-xs">
            <div className="font-semibold text-slate-900 truncate">{actor.name}</div>
            <div className="text-slate-500 truncate font-mono text-[11px]">{actor.email}</div>
            <div className="text-[#0F4C5C] font-medium mt-1">
              {ROLE_SHORT_LABELS[actor.role]}
              {actor.isImpersonating ? ' · โหมดทดสอบ' : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={() => logOut()}
            className="w-full py-2 px-3 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 flex items-center justify-center gap-2 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            ออกจากระบบ
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean 1-row Top Bar */}
        <header className="sticky top-0 z-20 h-16 bg-white border-b border-slate-200 px-5 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 border border-slate-200 cursor-pointer"
              aria-label="เปิดเมนู"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="text-sm text-slate-500 whitespace-nowrap truncate">
              พื้นที่ทำงาน <span className="mx-1.5 text-slate-300">/</span>{' '}
              <span className="font-semibold text-slate-900">{activeNavLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {actor.realRole === 'SUPER_ADMIN' && personas.length > 0 && (
              <label className="hidden sm:flex items-center gap-2 text-xs text-slate-600 whitespace-nowrap">
                <span>สลับบทบาททดสอบ:</span>
                <select
                  value={actor.userId}
                  onChange={(e) => handleSwitchPersona(Number(e.target.value))}
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-800 border border-slate-300 bg-white focus:outline-none focus:border-[#0F4C5C]"
                >
                  {personas.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({ROLE_SHORT_LABELS[p.role]})
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        </header>

        <main className="flex-1 p-5 lg:p-8 max-w-[1440px] w-full mx-auto">
          {activeTab === 'overview' && <OverviewView onNavigate={handleNavigate} />}
          {activeTab === 'campaigns' && (
            <CampaignsView
              userRole={actor.role}
              currentUid={actor.uid}
              initialCampaignId={deepLinkCampaignId}
              onClearInitialCampaign={() => setDeepLinkCampaignId(null)}
            />
          )}
          {activeTab === 'learners' && <LearnersView userRole={actor.role} />}
          {activeTab === 'templates' && <TemplatesView />}
          {activeTab === 'inbound' && <InboundView />}
          {activeTab === 'reports' && <ReportsView userRole={actor.role} />}
          {activeTab === 'users' && <UsersView realRole={actor.realRole} />}
          {activeTab === 'learner-portal' && <LearnerPortalView />}
        </main>
      </div>
    </div>
  );
}
