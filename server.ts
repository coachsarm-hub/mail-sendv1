import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { sql } from 'drizzle-orm';
import { db } from './src/db/index.ts';
import { getMailerMode } from './src/lib/mailer.ts';
import { getRedisStatus } from './src/lib/redis.ts';
import { requireAuth } from './src/middleware/auth.ts';
import { createRateLimiter } from './src/middleware/rate-limit.ts';
import webhooksRouter from './src/routes/webhooks.ts';
import coreRouter from './src/routes/core.ts';
import learnersRouter from './src/routes/learners.ts';
import templatesRouter from './src/routes/templates.ts';
import campaignsRouter from './src/routes/campaigns.ts';
import inboundRouter from './src/routes/inbound.ts';
import aiRouter from './src/routes/ai.ts';
import adminRouter from './src/routes/admin.ts';
import portalRouter from './src/routes/portal.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));

const apiRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 120,
  keyPrefix: 'api',
});

const allowedOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  const origin = req.headers.origin;
  if (origin) {
    const allowAll = allowedOrigins.length === 0 || allowedOrigins.includes('*');
    if (allowAll || allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    }
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

// Public health & readiness endpoints
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, mode: getMailerMode() });
});

app.get('/api/health/ready', async (_req, res) => {
  try {
    await db.execute(sql`SELECT 1`);
    res.json({
      ok: true,
      db: 'connected',
      redis: getRedisStatus(),
      mode: getMailerMode(),
    });
  } catch (error) {
    console.error('/api/health/ready DB check failed:', error);
    res.status(503).json({
      ok: false,
      db: 'disconnected',
      redis: getRedisStatus(),
    });
  }
});

// Public webhooks (verified via EMAIL_WEBHOOK_SECRET)
app.use('/api', webhooksRouter);

// Protected API routes (Firebase Auth + API rate limiting)
app.use('/api', requireAuth, apiRateLimiter);
app.use('/api', coreRouter);
app.use('/api', learnersRouter);
app.use('/api', templatesRouter);
app.use('/api', campaignsRouter);
app.use('/api', inboundRouter);
app.use('/api', aiRouter);
app.use('/api', adminRouter);
app.use('/api', portalRouter);

const isProd = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT || 3000);

async function startServer() {
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
