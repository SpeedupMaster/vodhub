import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

export const SESSION_COOKIE = 'vh_session';
const SESSION_DAYS = 30;
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;

/** M1 只有站点密码 + 单个用户 owner；多用户和邀请码在后续里程碑 */
export const OWNER = 'owner';

declare module 'fastify' {
  interface FastifyRequest {
    userKey: string;
  }
}

const sha = (s: string) => createHash('sha256').update(s).digest();

export function registerAuth(app: FastifyInstance, sitePassword: string, secureCookie: boolean) {
  const authEnabled = sitePassword.length > 0;
  const fails = new Map<string, { count: number; until: number }>();

  app.decorateRequest('userKey', '');

  const readSession = (req: FastifyRequest): string | null => {
    if (!authEnabled) return OWNER;
    const raw = req.cookies[SESSION_COOKIE];
    if (!raw) return null;
    const un = req.unsignCookie(raw);
    if (!un.valid || !un.value) return null;
    const [user, issued] = un.value.split('.');
    if (!user || !issued || Date.now() - Number(issued) > SESSION_DAYS * 86400_000) return null;
    return user;
  };

  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/') || req.url.startsWith('/api/auth/') || req.url === '/api/health') return;
    const user = readSession(req);
    if (!user) return reply.code(401).send({ error: '未登录' });
    req.userKey = user;
  });

  app.get('/api/auth/me', async (req) => {
    const user = readSession(req);
    return { authenticated: user !== null, authRequired: authEnabled };
  });

  app.post('/api/auth/login', async (req: FastifyRequest<{ Body: { password?: string } }>, reply: FastifyReply) => {
    if (!authEnabled) return { ok: true };
    const ip = req.ip;
    const f = fails.get(ip);
    if (f && f.count >= MAX_FAILS && f.until > Date.now()) {
      return reply.code(429).send({ error: '尝试次数过多，请 15 分钟后再试' });
    }
    const password = String(req.body?.password ?? '');
    if (!timingSafeEqual(sha(password), sha(sitePassword))) {
      const count = (f && f.until > Date.now() ? f.count : 0) + 1;
      fails.set(ip, { count, until: Date.now() + LOCK_MS });
      return reply.code(401).send({ error: '密码错误' });
    }
    fails.delete(ip);
    reply.setCookie(SESSION_COOKIE, `${OWNER}.${Date.now()}`, {
      signed: true,
      httpOnly: true,
      sameSite: 'lax',
      secure: secureCookie,
      path: '/',
      maxAge: SESSION_DAYS * 86400,
    });
    return { ok: true };
  });

  app.post('/api/auth/logout', async (_req, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });
}
