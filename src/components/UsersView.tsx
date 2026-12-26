import { useEffect, useState } from 'react';
import { authFetch } from '../lib/firebase.ts';
import { ROLE_LABELS, type UserRole } from '../lib/shared-types.ts';

interface UserRow {
  id: number;
  uid: string;
  email: string;
  name: string;
  role: UserRole;
  status: string;
  isSandboxPersona: boolean;
  linkedLearnerId: string | null;
}

const RBAC_MATRIX = [
  { cap: 'จัดการบัญชีและสิทธิ์', superAdmin: 'เต็ม', admin: 'จำกัด/ตามนโยบาย', staff: 'ไม่มี', learner: 'ไม่มี' },
  { cap: 'ดูข้อมูลหลักสูตร', superAdmin: 'ทั้งหมด', admin: 'ตามสิทธิ์', staff: 'ตามหลักสูตร', learner: 'ของตนเอง' },
  { cap: 'สร้าง Campaign', superAdmin: 'ได้', admin: 'ได้', staff: 'ได้', learner: 'ไม่ได้' },
  { cap: 'อนุมัติ Campaign (Four-eyes)', superAdmin: 'ได้/กำหนดนโยบาย', admin: 'ได้ (ไม่ใช่งานตนเอง)', staff: 'ไม่ได้', learner: 'ไม่ได้' },
  { cap: 'ส่งอีเมลออก', superAdmin: 'เฉพาะหลังอนุมัติ', admin: 'เฉพาะหลังอนุมัติ', staff: 'ไม่มีสิทธิ์ตรง', learner: 'ไม่ได้' },
  { cap: 'ส่งออกรายงาน CSV/Sheets', superAdmin: 'ทั้งหมด', admin: 'ตามขอบเขต', staff: 'จำกัด PDPA', learner: 'เฉพาะตนเอง' },
];

export function UsersView({ realRole }: { realRole: UserRole }) {
  const [rows, setRows] = useState<UserRow[]>([]);
  const [msg, setMsg] = useState<string | null>(null);

  const load = async () => {
    const res = await authFetch('/api/users');
    const json = await res.json();
    if (res.ok) setRows(json.users || []);
  };

  useEffect(() => {
    load();
  }, []);

  const handleRoleChange = async (id: number, role: UserRole) => {
    setMsg(null);
    const res = await authFetch(`/api/users/${id}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    });
    const json = await res.json();
    if (res.ok) {
      setMsg('อัปเดตสิทธิ์ผู้ใช้งานและบันทึกลง AuditLogs เรียบร้อยแล้ว');
      load();
    } else {
      setMsg(json.error || 'อัปเดตสิทธิ์ไม่สำเร็จ');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-slate-900">บัญชีผู้ใช้งานและตารางสิทธิ์ (RBAC Matrix)</h2>
        <p className="text-sm text-slate-600 mt-1">
          ควบคุมสิทธิ์การเข้าถึงระดับ API Backend ตามบทบาท และใช้หลักการ Four-eyes ป้องกันผู้สร้างอนุมัติงานตนเอง
        </p>
      </div>

      {msg && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">{msg}</div>
      )}

      <div className="bg-white border border-slate-200 overflow-x-auto">
        <div className="px-5 py-4 border-b border-slate-200 text-sm font-semibold text-slate-900">
          รายชื่อบัญชีผู้ใช้และบัญชีทดสอบ (Sandbox Personas)
        </div>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-slate-500 border-b border-slate-200 bg-slate-50/70">
              <th className="py-3 px-5 font-medium">ชื่อ-สกุล</th>
              <th className="py-3 px-4 font-medium">อีเมล</th>
              <th className="py-3 px-4 font-medium">ประเภท</th>
              <th className="py-3 px-5 font-medium">บทบาท (Role)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((u) => (
              <tr key={u.id}>
                <td className="py-3 px-5 font-medium text-slate-900">{u.name}</td>
                <td className="py-3 px-4 font-mono text-xs text-slate-600">{u.email}</td>
                <td className="py-3 px-4 text-xs text-slate-500">
                  {u.isSandboxPersona ? 'บัญชีทดสอบระบบ' : 'บัญชี Google จริง'}
                </td>
                <td className="py-3 px-5">
                  {realRole === 'SUPER_ADMIN' && u.isSandboxPersona ? (
                    <select
                      value={u.role}
                      onChange={(e) => handleRoleChange(u.id, e.target.value as UserRole)}
                      className="px-2.5 py-1 text-xs border border-slate-300 bg-white"
                    >
                      {Object.entries(ROLE_LABELS).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="text-xs font-medium text-slate-800">{ROLE_LABELS[u.role]}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="bg-white border border-slate-200 overflow-x-auto">
        <div className="px-5 py-4 border-b border-slate-200 text-sm font-semibold text-slate-900">
          ตารางสิทธิ์ตาม System Blueprint (หัวข้อ 7)
        </div>
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-slate-500 border-b border-slate-200 bg-slate-50/70">
              <th className="py-3 px-5 font-medium">ความสามารถ</th>
              <th className="py-3 px-4 font-medium">Super Admin</th>
              <th className="py-3 px-4 font-medium">Admin / ผู้อนุมัติ</th>
              <th className="py-3 px-4 font-medium">Staff</th>
              <th className="py-3 px-5 font-medium">Learner</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {RBAC_MATRIX.map((r) => (
              <tr key={r.cap}>
                <td className="py-2.5 px-5 font-medium text-slate-900">{r.cap}</td>
                <td className="py-2.5 px-4 text-slate-700">{r.superAdmin}</td>
                <td className="py-2.5 px-4 text-slate-700">{r.admin}</td>
                <td className="py-2.5 px-4 text-slate-600">{r.staff}</td>
                <td className="py-2.5 px-5 text-slate-500">{r.learner}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
