# MailFlow EDU — Student Email Management & Approval System

ระบบบริหารจัดการรับ–ส่งอีเมลผู้เรียนและการอนุมัติก่อนส่ง (Human-in-the-loop) พร้อมระบบสิทธิ์ RBAC, Idempotency Key ป้องกันการส่งซ้ำ, Suppression List และ Gemini AI ช่วยวิเคราะห์แคมเปญและจัดหมวดอีเมลขาเข้า

---

## สถาปัตยกรรมระบบ (Architecture)

* **Frontend (Vercel):** React 19 + TypeScript + Vite + Tailwind CSS v4 (`vercel.json` สำหรับ SPA routing)
* **Backend (Railway / Node.js):** Express (`server.ts`) รองรับ CORS และเสิร์ฟ REST API (`/api/*`)
* **Database (PostgreSQL):** Drizzle ORM (`src/db/schema.ts`) จำนวน 13 ตาราง รองรับทั้ง `DATABASE_URL` และ `SQL_HOST`
* **Authentication:** Firebase Authentication (Google Sign-In) + Server-side Token Verification (`firebase-admin`)
* **AI Analysis:** Gemini API (`src/lib/gemini-server.ts`) พร้อม `redactPii()` ปิดบังข้อมูลส่วนบุคคล (PDPA)

---

## การติดตั้งและทดสอบบนเครื่อง (Local Setup)

**ข้อกำหนดเบื้องต้น:** Node.js v22+ และ PostgreSQL 16+

1. **ติดตั้ง Dependencies**
   ```bash
   npm install --legacy-peer-deps
   ```
   *(ใช้ `--legacy-peer-deps` เพื่อรองรับ `esbuild` ระหว่าง `vite` และ `drizzle-kit`)*

2. **ตั้งค่าไฟล์ `.env`**
   คัดลอก `.env.example` เป็น `.env` แล้วกรอกค่า:
   ```bash
   cp .env.example .env
   ```
   ตัวแปรสำคัญ:
   * `GEMINI_API_KEY`: API Key สำหรับ Gemini AI
   * `DATABASE_URL` (หรือ `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD`)

3. **สร้างตารางฐานข้อมูล (Drizzle Push)**
   ```bash
   npm run db:push
   ```

4. **รันเซิร์ฟเวอร์พัฒนา**
   ```bash
   npm run dev
   ```
   เปิด `http://localhost:3000` (หากใช้ Google Sign-In ต้องเพิ่ม `localhost` ใน Firebase Console > Authentication > Settings > Authorized domains)

5. **ตรวจสอบ TypeScript & Production Build**
   ```bash
   npm run lint
   npm run build
   ```

---

## การ Deploy (Vercel Frontend + Railway Backend)

### 1. Backend + PostgreSQL บน Railway
* เชื่อม GitHub repository และเพิ่ม **PostgreSQL** service
* **Build Command:** `npm install --legacy-peer-deps && npm run build`
* **Start Command:** `npm start`
* **Environment Variables:**
  * `NODE_ENV=production`
  * `DATABASE_URL=${{Postgres.DATABASE_URL}}`
  * `GEMINI_API_KEY=<คีย์ของคุณ>`
  * `CORS_ORIGIN=https://<your-frontend>.vercel.app`
* หลังสร้างฐานข้อมูล รัน `npm run db:push` เพื่อสร้างตาราง

### 2. Frontend บน Vercel
* Import repository เดียวกันเข้า Vercel (อ่านค่าจาก `vercel.json` อัตโนมัติ)
* **Environment Variable:**
  * `VITE_API_BASE_URL=https://<your-backend>.up.railway.app`
* เพิ่มโดเมน `*.vercel.app` ใน Firebase Console > Authorized domains

---

## ขั้นตอนการ Commit & Push ขึ้น GitHub ตามลำดับ

เมื่อมีการแก้ไขโค้ดในเครื่องและต้องการอัปเดตขึ้น GitHub (`https://github.com/coachsarm-hub/mail-sendv1.git`):

1. **ตรวจสอบสถานะไฟล์ที่แก้ไข** (เช็กว่าไม่มี `.env` หรือไฟล์ความลับติดมา)
   ```bash
   git status
   ```
2. **ตรวจสอบความสมบูรณ์ก่อน Commit** (แนะนำ)
   ```bash
   npm run lint && npm run build
   ```
3. **เลือกไฟล์เข้า Staging**
   ```bash
   git add .
   ```
   *(หรือระบุเฉพาะไฟล์ เช่น `git add README.md server.ts`)*
4. **สร้าง Commit พร้อมข้อความอธิบาย**
   ```bash
   git commit -m "คำอธิบายสิ่งที่แก้ไข"
   ```
5. **Push ขึ้น GitHub (สาขา `main`)**
   ```bash
   git push origin main
   ```
   *(หากทำงานหลายเครื่อง ให้รัน `git pull --rebase origin main` ก่อน push)*
