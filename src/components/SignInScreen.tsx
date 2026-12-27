import { useState } from 'react';
import { ShieldCheck, MailCheck, Bot, FileSpreadsheet } from 'lucide-react';
import { signInWithGoogle } from '../lib/firebase.ts';

export function SignInScreen() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async () => {
    setLoading(true);
    setError(null);
    try {
      await signInWithGoogle();
    } catch (err: unknown) {
      console.error('Sign in failed:', err);
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (code === 'auth/unauthorized-domain') {
        setError(
          `โดเมนนี้ (${window.location.hostname}) ยังไม่ได้รับอนุญาตใน Firebase Console (auth/unauthorized-domain)`,
        );
      } else if (code === 'auth/popup-blocked') {
        setError('เบราว์เซอร์บล็อกหน้าต่างเข้าสู่ระบบ กรุณาอนุญาต Pop-up แล้วลองใหม่ (auth/popup-blocked)');
      } else if (code === 'auth/popup-closed-by-user') {
        setError('ปิดหน้าต่างเข้าสู่ระบบก่อนดำเนินการเสร็จสิ้น กรุณาลองใหม่อีกครั้ง');
      } else {
        setError(
          code
            ? `ไม่สามารถเข้าสู่ระบบด้วย Google ได้ (${code})`
            : 'ไม่สามารถเข้าสู่ระบบด้วย Google ได้ กรุณาลองใหม่อีกครั้ง',
        );
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F7F9] flex items-center justify-center p-6">
      <div className="w-full max-w-5xl bg-white border border-slate-200 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
        <div className="lg:col-span-7 p-10 lg:p-14 flex flex-col justify-between bg-[#0F4C5C] text-white">
          <div>
            <div className="text-sm font-medium tracking-wide text-teal-100">
              MailFlow EDU · System Blueprint Prototype
            </div>
            <h1 className="mt-6 text-3xl lg:text-4xl font-semibold leading-tight text-balance">
              ระบบบริหารจัดการรับ–ส่งอีเมลผู้เรียน และการอนุมัติก่อนส่ง
            </h1>
            <p className="mt-4 text-teal-50/90 text-base leading-relaxed max-w-xl">
              ต้นแบบเว็บแอพพลิเคชันสำหรับทดสอบกระบวนการคัดกรองผู้เรียน ตรวจสอบแคมเปญแบบ Human-in-the-loop
              ป้องกันการส่งซ้ำด้วย Idempotency Key และใช้ Gemini AI ช่วยจัดหมวดอีเมลขาเข้า
            </p>
          </div>

          <div className="mt-10 pt-8 border-t border-white/15 grid grid-cols-1 sm:grid-cols-2 gap-6 text-sm">
            <div className="flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-teal-200 shrink-0 mt-0.5" />
              <div>
                <div className="font-medium text-white">RBAC & Four-eyes</div>
                <div className="text-teal-100/80 text-xs mt-1">
                  แยกสิทธิ์ผู้สร้างกับผู้อนุมัติ และล็อกเวอร์ชันหลังอนุมัติ
                </div>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <MailCheck className="w-5 h-5 text-teal-200 shrink-0 mt-0.5" />
              <div>
                <div className="font-medium text-white">Idempotency & Sandbox</div>
                <div className="text-teal-100/80 text-xs mt-1">
                  ทดสอบ Retry และ Bounce โดยไม่ส่งซ้ำผู้ที่สำเร็จแล้ว
                </div>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Bot className="w-5 h-5 text-teal-200 shrink-0 mt-0.5" />
              <div>
                <div className="font-medium text-white">AI Triage พร้อมกัน Prompt Injection</div>
                <div className="text-teal-100/80 text-xs mt-1">
                  ปกปิดข้อมูลส่วนบุคคล (PII) ก่อนส่งเข้าวิเคราะห์
                </div>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <FileSpreadsheet className="w-5 h-5 text-teal-200 shrink-0 mt-0.5" />
              <div>
                <div className="font-medium text-white">รายงานส่งออก Google Sheets</div>
                <div className="text-teal-100/80 text-xs mt-1">
                  แยกฐานข้อมูลหลัก Cloud SQL ออกจากไฟล์รายงาน
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-5 p-10 lg:p-12 flex flex-col justify-center bg-white">
          <div className="text-xs text-slate-500 font-medium">เข้าสู่ระบบพื้นที่ทดสอบ</div>
          <h2 className="mt-2 text-2xl font-semibold text-slate-900">เริ่มต้นทดสอบระบบ</h2>
          <p className="mt-2 text-sm text-slate-600 leading-relaxed">
            เข้าสู่ระบบด้วยบัญชี Google บัญชีแรกที่เข้าใช้งานจะได้รับสิทธิ์ Super Admin และสามารถสลับมุมมองทดสอบเป็น
            Admin, Staff หรือ Learner ได้จากแถบด้านบน
          </p>

          {error && (
            <div className="mt-5 p-3 border border-red-200 bg-red-50 text-sm text-red-700">
              {error}
            </div>
          )}

          <button
            type="button"
            onClick={handleLogin}
            disabled={loading}
            className="mt-8 w-full py-3 px-4 bg-[#0F4C5C] hover:bg-[#0B3945] text-white text-sm font-medium transition-colors flex items-center justify-center gap-3 cursor-pointer disabled:opacity-60"
          >
            <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
              />
              <path
                fill="currentColor"
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
              />
              <path
                fill="currentColor"
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
              />
              <path
                fill="currentColor"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
              />
            </svg>
            <span>{loading ? 'กำลังเชื่อมต่อ...' : 'เข้าสู่ระบบด้วย Google'}</span>
          </button>

          <p className="mt-6 text-xs text-slate-500 leading-relaxed">
            ระบบทำงานในโหมด <span className="font-medium text-slate-700">Sandbox Simulation</span>{' '}
            จะไม่มีการส่งอีเมลจริงออกไปยังกล่องจดหมายภายนอก
          </p>
        </div>
      </div>
    </div>
  );
}
