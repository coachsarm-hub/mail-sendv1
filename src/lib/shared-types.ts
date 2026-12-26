export type UserRole = 'SUPER_ADMIN' | 'ADMIN' | 'STAFF' | 'LEARNER';

export type CampaignStatus =
  | 'DRAFT'
  | 'PENDING_REVIEW'
  | 'APPROVED'
  | 'REJECTED'
  | 'QUEUED'
  | 'SENDING'
  | 'SENT'
  | 'PARTIALLY_FAILED'
  | 'FAILED'
  | 'CANCELLED';

export type RecipientSendStatus =
  | 'PENDING'
  | 'QUEUED'
  | 'SENT'
  | 'FAILED'
  | 'BOUNCED'
  | 'SUPPRESSED'
  | 'CANCELLED';

export type InboundCategory =
  | 'INFO_REQUEST'
  | 'RESCHEDULE'
  | 'DATA_UPDATE'
  | 'ENROLLMENT_ISSUE'
  | 'OPT_OUT'
  | 'OTHER';

export type InboundReviewStatus =
  | 'NEW'
  | 'AI_SUGGESTED'
  | 'VERIFIED'
  | 'REPLIED'
  | 'ESCALATED';

export const ROLE_LABELS: Record<UserRole, string> = {
  SUPER_ADMIN: 'ผู้ดูแลระบบ (Super Admin)',
  ADMIN: 'ผู้อนุมัติ (Admin)',
  STAFF: 'เจ้าหน้าที่หลักสูตร (Staff)',
  LEARNER: 'ผู้เรียน (Learner)',
};

export const ROLE_SHORT_LABELS: Record<UserRole, string> = {
  SUPER_ADMIN: 'Super Admin',
  ADMIN: 'Admin',
  STAFF: 'Staff',
  LEARNER: 'Learner',
};

export const CAMPAIGN_STATUS_META: Record<
  CampaignStatus,
  { label: string; colorClass: string; dotColor: string; description: string }
> = {
  DRAFT: {
    label: 'ฉบับร่าง',
    colorClass: 'text-slate-600',
    dotColor: 'bg-slate-400',
    description: 'กำลังจัดเตรียมและแก้ไขได้',
  },
  PENDING_REVIEW: {
    label: 'รอตรวจสอบ',
    colorClass: 'text-amber-700',
    dotColor: 'bg-amber-500',
    description: 'ส่งให้ Admin ตรวจสอบรายชื่อและเนื้อหา',
  },
  APPROVED: {
    label: 'อนุมัติแล้ว',
    colorClass: 'text-emerald-700',
    dotColor: 'bg-emerald-600',
    description: 'ล็อกเวอร์ชันและพร้อมเข้าคิวส่ง',
  },
  REJECTED: {
    label: 'ไม่อนุมัติ',
    colorClass: 'text-red-700',
    dotColor: 'bg-red-600',
    description: 'ต้องแก้ไขตามเหตุผลและส่งตรวจใหม่',
  },
  QUEUED: {
    label: 'อยู่ในคิวส่ง',
    colorClass: 'text-sky-700',
    dotColor: 'bg-sky-600',
    description: 'รอระบบส่งตามอัตราที่กำหนด',
  },
  SENDING: {
    label: 'กำลังส่ง',
    colorClass: 'text-sky-700',
    dotColor: 'bg-sky-600',
    description: 'ระบบกำลังทยอยส่งออก',
  },
  SENT: {
    label: 'ส่งสำเร็จครบ',
    colorClass: 'text-emerald-700',
    dotColor: 'bg-emerald-600',
    description: 'ผู้ให้บริการรับรายการครบทั้งหมด',
  },
  PARTIALLY_FAILED: {
    label: 'ส่งสำเร็จบางส่วน',
    colorClass: 'text-amber-700',
    dotColor: 'bg-amber-500',
    description: 'มีบางรายการส่งไม่สำเร็จ สามารถ Retry ได้',
  },
  FAILED: {
    label: 'ล้มเหลว',
    colorClass: 'text-red-700',
    dotColor: 'bg-red-600',
    description: 'ไม่สามารถส่งออกได้ตามเงื่อนไข',
  },
  CANCELLED: {
    label: 'ยกเลิกแล้ว',
    colorClass: 'text-slate-500',
    dotColor: 'bg-slate-400',
    description: 'หยุดรายการที่ยังไม่ถูกส่งเรียบร้อยแล้ว',
  },
};

export const RECIPIENT_STATUS_LABELS: Record<RecipientSendStatus, { label: string; colorClass: string }> = {
  PENDING: { label: 'รอส่ง', colorClass: 'text-slate-600' },
  QUEUED: { label: 'อยู่ในคิว', colorClass: 'text-sky-700' },
  SENT: { label: 'ส่งสำเร็จ', colorClass: 'text-emerald-700' },
  FAILED: { label: 'ส่งไม่สำเร็จ (ชั่วคราว)', colorClass: 'text-amber-700' },
  BOUNCED: { label: 'ตีกลับถาวร', colorClass: 'text-red-700' },
  SUPPRESSED: { label: 'ระงับการส่ง', colorClass: 'text-slate-500' },
  CANCELLED: { label: 'ยกเลิก', colorClass: 'text-slate-500' },
};

export const ENROLLMENT_STATUS_LABELS: Record<string, string> = {
  CONFIRMED: 'ยืนยันลงทะเบียน',
  PENDING: 'รอชำระ/รอยืนยัน',
  COMPLETED: 'จบหลักสูตร',
  CANCELLED: 'ยกเลิก',
};

export const INBOUND_CATEGORY_LABELS: Record<InboundCategory, string> = {
  INFO_REQUEST: 'ขอข้อมูลหลักสูตร',
  RESCHEDULE: 'ขอเลื่อน/เปลี่ยนวัน',
  DATA_UPDATE: 'แก้ไขข้อมูลส่วนตัว',
  ENROLLMENT_ISSUE: 'ปัญหาการลงทะเบียน',
  OPT_OUT: 'ขอยกเลิกรับอีเมล',
  OTHER: 'เรื่องอื่น ๆ',
};

export const INBOUND_REVIEW_LABELS: Record<InboundReviewStatus, { label: string; colorClass: string }> = {
  NEW: { label: 'รอตรวจสอบ', colorClass: 'text-amber-700' },
  AI_SUGGESTED: { label: 'AI เสนอหมวดแล้ว', colorClass: 'text-sky-700' },
  VERIFIED: { label: 'เจ้าหน้าที่ยืนยันแล้ว', colorClass: 'text-emerald-700' },
  REPLIED: { label: 'บันทึกการตอบกลับแล้ว', colorClass: 'text-emerald-800' },
  ESCALATED: { label: 'ส่งต่อหัวหน้างาน', colorClass: 'text-red-700' },
};

export const ALLOWED_TEMPLATE_VARIABLES = [
  'learner_name',
  'learner_id',
  'course_name',
  'course_id',
  'start_date',
  'end_date',
  'venue',
  'contact_email',
] as const;

export function extractTemplateVariables(text: string): string[] {
  const matches = text.match(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g) || [];
  return Array.from(
    new Set(matches.map((m) => m.replace(/\{\{|\}\}/g, '').trim())),
  );
}

export function renderTemplateText(
  template: string,
  vars: Record<string, string>,
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    return Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : `{{${key}}}`;
  });
}

export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export const PRE_SEND_CHECKLIST = [
  'Campaign มีชื่อ วัตถุประสงค์ และหลักสูตรชัดเจน',
  'ตรวจสอบกลุ่มผู้เรียนและสถานะการลงทะเบียนแล้ว',
  'ตรวจสอบจำนวนผู้รับและอีเมลซ้ำแล้ว',
  'ตรวจสอบผู้รับที่ถูกระงับหรือขอหยุดรับ (SuppressionList) แล้ว',
  'ตรวจสอบหัวเรื่อง เนื้อหา ตัวแปร และไฟล์แนบแล้ว',
  'Preview ตัวอย่างอีเมลและรายชื่อผู้รับแล้ว',
  'Admin อนุมัติ Campaign Version ที่จะส่งแล้ว',
  'ระบบล็อก snapshot รายชื่อและเนื้อหาแล้ว',
  'กำหนด batch size / rate limit และแผน retry แล้ว',
  'ตรวจสอบผลส่งและเตรียมบันทึก Google Sheets หลังส่งแล้ว',
];

export const DEFAULT_GOOGLE_SHEET_URL =
  'https://docs.google.com/spreadsheets/d/1oFsdkzx3H28yUWtAvCrZHDBYf3cqFSSvJRjWJBDCYe8/edit?usp=sharing';
