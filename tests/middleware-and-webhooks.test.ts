import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { requireRoles, type AuthRequest } from '../src/middleware/auth.ts';
import { createRateLimiter } from '../src/middleware/rate-limit.ts';
import webhooksRouter from '../src/routes/webhooks.ts';
import type { UserRole } from '../src/lib/shared-types.ts';

function buildRbacTestApp(role: UserRole) {
  const app = express();
  app.use((req, _res, next) => {
    (req as AuthRequest).actor = {
      realUserId: 1,
      realUid: `uid-${role.toLowerCase()}`,
      realRole: role,
      userId: 1,
      uid: `uid-${role.toLowerCase()}`,
      email: `${role.toLowerCase()}@example.com`,
      name: role,
      role,
      linkedLearnerId: role === 'LEARNER' ? 'LRN-1001' : null,
      isImpersonating: false,
    };
    next();
  });

  app.post('/approve', requireRoles(['SUPER_ADMIN', 'ADMIN']), (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/staff-area', requireRoles(['SUPER_ADMIN', 'ADMIN', 'STAFF']), (_req, res) => {
    res.json({ ok: true });
  });

  return app;
}

describe('RBAC Middleware (requireRoles)', () => {
  it('blocks STAFF from admin-only approval endpoints with 403', async () => {
    const app = buildRbacTestApp('STAFF');
    const res = await request(app).post('/approve');
    expect(res.status).toBe(403);
  });

  it('allows ADMIN to access approval endpoints with 200', async () => {
    const app = buildRbacTestApp('ADMIN');
    const res = await request(app).post('/approve');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it('blocks LEARNER from staff endpoints with 403', async () => {
    const app = buildRbacTestApp('LEARNER');
    const res = await request(app).get('/staff-area');
    expect(res.status).toBe(403);
  });
});

describe('Rate Limiter Middleware', () => {
  it('enforces max requests per window and returns 429 with Retry-After', async () => {
    const app = express();
    app.get(
      '/limited',
      createRateLimiter({
        windowMs: 60_000,
        max: 2,
        keyPrefix: 'test-limit',
        keyGenerator: () => 'fixed-client',
      }),
      (_req, res) => res.json({ ok: true }),
    );

    const r1 = await request(app).get('/limited');
    expect(r1.status).toBe(200);
    expect(r1.headers['x-ratelimit-remaining']).toBe('1');

    const r2 = await request(app).get('/limited');
    expect(r2.status).toBe(200);
    expect(r2.headers['x-ratelimit-remaining']).toBe('0');

    const r3 = await request(app).get('/limited');
    expect(r3.status).toBe(429);
    expect(r3.headers['retry-after']).toBeDefined();
  });
});

describe('Webhook Security Guards', () => {
  const originalEnv = process.env.NODE_ENV;
  const originalSecret = process.env.EMAIL_WEBHOOK_SECRET;

  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
    if (originalSecret === undefined) {
      delete process.env.EMAIL_WEBHOOK_SECRET;
    } else {
      process.env.EMAIL_WEBHOOK_SECRET = originalSecret;
    }
  });

  it('returns 503 in production if EMAIL_WEBHOOK_SECRET is missing', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.EMAIL_WEBHOOK_SECRET;

    const app = express();
    app.use(express.json());
    app.use('/api', webhooksRouter);

    const res = await request(app)
      .post('/api/webhooks/email-events')
      .send({ type: 'email.bounced', data: { email: 'a@example.com' } });

    expect(res.status).toBe(503);
  });

  it('returns 401 when x-webhook-secret does not match', async () => {
    process.env.NODE_ENV = 'production';
    process.env.EMAIL_WEBHOOK_SECRET = 'super-secret-123';

    const app = express();
    app.use(express.json());
    app.use('/api', webhooksRouter);

    const res = await request(app)
      .post('/api/webhooks/email-events')
      .set('x-webhook-secret', 'wrong-secret')
      .send({ type: 'email.bounced', data: { email: 'a@example.com' } });

    expect(res.status).toBe(401);
  });

  it('returns 400 when payload is missing event type or target', async () => {
    process.env.NODE_ENV = 'production';
    process.env.EMAIL_WEBHOOK_SECRET = 'super-secret-123';

    const app = express();
    app.use(express.json());
    app.use('/api', webhooksRouter);

    const res = await request(app)
      .post('/api/webhooks/email-events')
      .set('x-webhook-secret', 'super-secret-123')
      .send({});

    expect(res.status).toBe(400);
  });
});
