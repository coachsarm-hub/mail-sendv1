import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { authFetch } from '../lib/firebase.ts';
import {
  ALLOWED_TEMPLATE_VARIABLES,
  extractTemplateVariables,
  renderTemplateText,
} from '../lib/shared-types.ts';

interface Template {
  templateId: string;
  name: string;
  category: string;
  subject: string;
  body: string;
  version: number;
  status: string;
  updatedBy: string;
  updatedAt: string;
}

const SAMPLE_VARS: Record<string, string> = {
  learner_name: 'กมลชนก แสงทอง',
  learner_id: 'LRN-1001',
  course_name: 'AI Productivity สำหรับผู้บริหารและทีมงาน รุ่นที่ 5',
  course_id: 'CRS-2026-01',
  start_date: '2027-01-16',
  end_date: '2027-01-17',
  venue: 'ห้องประชุมใหญ่ ชั้น 4 อาคารนวัตกรรม',
  contact_email: 'training@edu-training.example.th',
};

export function TemplatesView() {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [selected, setSelected] = useState<Template | null>(null);
  const [editing, setEditing] = useState({
    templateId: '',
    name: '',
    category: 'GENERAL',
    subject: '',
    body: '',
    status: 'ACTIVE',
  });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const load = async () => {
    const res = await authFetch('/api/templates');
    const json = await res.json();
    if (res.ok) {
      setTemplates(json.templates || []);
      if (!selected && json.templates?.length) {
        selectTemplate(json.templates[0]);
      }
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectTemplate = (t: Template) => {
    setSelected(t);
    setEditing({
      templateId: t.templateId,
      name: t.name,
      category: t.category,
      subject: t.subject,
      body: t.body,
      status: t.status,
    });
    setMsg(null);
  };

  const handleNew = () => {
    setSelected(null);
    setEditing({
      templateId: '',
      name: '',
      category: 'GENERAL',
      subject: '[แจ้งข่าวสาร] {{course_name}}',
      body: `เรียน คุณ{{learner_name}}\n\nรายละเอียดหลักสูตร {{course_name}} ({{course_id}})\nวันที่: {{start_date}} – {{end_date}}\n\n---\nวัตถุประสงค์: แจ้งข้อมูลการอบรม\nติดต่อเจ้าหน้าที่: {{contact_email}}`,
      status: 'ACTIVE',
    });
    setMsg(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    try {
      const payload = { ...editing, templateId: editing.templateId || undefined };
      const res = await authFetch('/api/templates', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'บันทึกไม่สำเร็จ');
      setMsg({ type: 'ok', text: `บันทึกแม่แบบเวอร์ชัน v${json.template.version} เรียบร้อยแล้ว` });
      await load();
      setSelected(json.template);
      setEditing((prev) => ({ ...prev, templateId: json.template.templateId }));
    } catch (err) {
      setMsg({ type: 'err', text: err instanceof Error ? err.message : 'เกิดข้อผิดพลาด' });
    } finally {
      setSaving(false);
    }
  };

  const usedVars = extractTemplateVariables(`${editing.subject}\n${editing.body}`);
  const unknownVars = usedVars.filter(
    (v) => !(ALLOWED_TEMPLATE_VARIABLES as readonly string[]).includes(v),
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">แม่แบบอีเมลและตัวแปรแทนค่า (Email Templates)</h2>
          <p className="text-sm text-slate-600 mt-1">
            ทุกครั้งที่แก้ไขแม่แบบ ระบบจะเพิ่มหมายเลขเวอร์ชันอัตโนมัติ โดยไม่กระทบ Snapshot ของแคมเปญเดิมที่อนุมัติแล้ว
          </p>
        </div>
        <button
          type="button"
          onClick={handleNew}
          className="px-3.5 py-2 text-xs font-medium text-white bg-[#0F4C5C] hover:bg-[#0B3945] flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          สร้างแม่แบบใหม่
        </button>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-4 bg-white border border-slate-200 divide-y divide-slate-100">
          {templates.map((t) => (
            <button
              key={t.templateId}
              type="button"
              onClick={() => selectTemplate(t)}
              className={`w-full text-left px-5 py-4 transition-colors cursor-pointer ${
                selected?.templateId === t.templateId ? 'bg-[#ECF4F6]' : 'hover:bg-slate-50'
              }`}
            >
              <div className="text-xs font-mono text-slate-500 tabular-nums">
                {t.templateId} · v{t.version} · {t.category}
              </div>
              <div className="text-sm font-medium text-slate-900 mt-1">{t.name}</div>
              <div className="text-xs text-slate-500 mt-1 truncate">{t.subject}</div>
            </button>
          ))}
        </div>

        <div className="xl:col-span-8 space-y-5">
          <form onSubmit={handleSave} className="bg-white border border-slate-200 p-6 space-y-4">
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

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">ชื่อแม่แบบ</label>
                <input
                  required
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 focus:outline-none focus:border-[#0F4C5C]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">หมวดหมู่</label>
                <select
                  value={editing.category}
                  onChange={(e) => setEditing({ ...editing, category: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 bg-white focus:outline-none focus:border-[#0F4C5C]"
                >
                  <option value="ORIENTATION">เตรียมความพร้อมก่อนอบรม</option>
                  <option value="REMINDER">แจ้งเตือนกำหนดการ</option>
                  <option value="SCHEDULE_CHANGE">แจ้งเปลี่ยนกำหนดการ</option>
                  <option value="FOLLOW_UP">ติดตามผล / ประเมิน</option>
                  <option value="GENERAL">ทั่วไป</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">หัวเรื่องอีเมล (Subject)</label>
              <input
                required
                value={editing.subject}
                onChange={(e) => setEditing({ ...editing, subject: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 focus:outline-none focus:border-[#0F4C5C]"
              />
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                <label className="text-xs font-medium text-slate-600">เนื้อหาอีเมล (คลิกแทรกตัวแปรได้)</label>
                <div className="flex flex-wrap gap-1.5">
                  {ALLOWED_TEMPLATE_VARIABLES.map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() =>
                        setEditing((prev) => ({ ...prev, body: `${prev.body} {{${v}}}` }))
                      }
                      className="px-2 py-0.5 text-[11px] font-mono text-slate-700 bg-slate-100 hover:bg-slate-200 cursor-pointer"
                    >
                      {`{{${v}}}`}
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                required
                rows={9}
                value={editing.body}
                onChange={(e) => setEditing({ ...editing, body: e.target.value })}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 focus:outline-none focus:border-[#0F4C5C]"
              />
              {unknownVars.length > 0 && (
                <div className="mt-2 text-xs text-red-700">
                  พบตัวแปรที่ไม่อยู่ในรายการมาตรฐาน: {unknownVars.map((v) => `{{${v}}}`).join(', ')}
                </div>
              )}
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-xs font-medium text-white bg-[#0F4C5C] hover:bg-[#0B3945] cursor-pointer disabled:opacity-60"
              >
                {saving ? 'กำลังบันทึก...' : selected ? 'บันทึกเป็นเวอร์ชันใหม่' : 'สร้างแม่แบบ'}
              </button>
            </div>
          </form>

          {/* Live Rendered Preview */}
          <div className="bg-white border border-slate-200 p-6">
            <div className="text-xs text-slate-500 font-medium mb-2">ตัวอย่างการแสดงผลจริง (Live Preview)</div>
            <div className="border-b border-slate-200 pb-3 text-sm font-semibold text-slate-900">
              {renderTemplateText(editing.subject, SAMPLE_VARS)}
            </div>
            <pre className="mt-3 text-sm text-slate-700 whitespace-pre-wrap font-sans leading-relaxed">
              {renderTemplateText(editing.body, SAMPLE_VARS)}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
