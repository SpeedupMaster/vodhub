import type { AuthMe, UserRole } from '@vodhub/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { RecoveryService } from './services/recovery.ts';
import { OWNER, UserError, type UsersService } from './services/users.ts';

export { OWNER };

export const SESSION_COOKIE = 'vh_session';
const SESSION_DAYS = 30;
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;

declare module 'fastify' {
  interface FastifyRequest {
    userKey: string;
    userRole: UserRole;
  }
}

/** 不需要登录的接口 */
const PUBLIC = new Set(['/api/health', '/api/auth/me', '/api/auth/login', '/api/auth/logout', '/api/auth/register', '/api/auth/forgot', '/api/auth/reset']);
const isPublic = (url: string) => {
  const path = url.split('?')[0]!;
  return PUBLIC.has(path) || path.startsWith('/api/auth/invite/');
};

/**
 * 登录与会话。cookie 内容为 `<userKey>.<签发时间>.<sessionVersion>`（签名）：
 * 改密码、停用账号、“退出所有设备”都会让 sessionVersion 加一，旧 cookie 立即失效。
 */
export function registerAuth(app: FastifyInstance, users: UsersService, secureCookie: boolean, recovery: RecoveryService) {
  const fails = new Map<string, { count: number; until: number }>();

  app.decorateRequest('userKey', '');
  app.decorateRequest('userRole', 'user');

  /** 免密码模式返回站长；否则校验 cookie，返回有效的账号 */
  const readSession = async (req: FastifyRequest) => {
    if (!(await users.authRequired())) return users.byKey(OWNER);
    const raw = req.cookies[SESSION_COOKIE];
    if (!raw) return null;
    const un = req.unsignCookie(raw);
    if (!un.valid || !un.value) return null;
    const [key, issued, ver] = un.value.split('.');
    if (!key || !issued || Date.now() - Number(issued) > SESSION_DAYS * 86400_000) return null;
    const user = await users.byKey(key);
    // M5 及以前的 cookie 没有版本号，视为 1
    if (!user || user.disabled || user.sessionVersion !== Number(ver ?? 1)) return null;
    return user;
  };

  const issue = (reply: FastifyReply, key: string, version: number) => {
    reply.setCookie(SESSION_COOKIE, `${key}.${Date.now()}.${version}`, {
      signed: true,
      httpOnly: true,
      sameSite: 'lax',
      secure: secureCookie,
      path: '/',
      maxAge: SESSION_DAYS * 86400,
    });
  };

  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/') || isPublic(req.url)) return;
    const user = await readSession(req);
    if (!user) return reply.code(401).send({ error: '未登录' });
    req.userKey = user.key;
    req.userRole = user.role;
    if (req.url.startsWith('/api/admin/') && user.role !== 'admin') return reply.code(403).send({ error: '需要管理员权限' });
  });

  /** 登录 / 注册失败次数限制（按 IP） */
  const limited = (req: FastifyRequest, reply: FastifyReply) => {
    const f = fails.get(req.ip);
    if (f && f.count >= MAX_FAILS && f.until > Date.now()) {
      void reply.code(429).send({ error: '尝试次数过多，请 15 分钟后再试' });
      return true;
    }
    return false;
  };
  const failed = (req: FastifyRequest) => {
    const f = fails.get(req.ip);
    fails.set(req.ip, { count: (f && f.until > Date.now() ? f.count : 0) + 1, until: Date.now() + LOCK_MS });
  };

  app.get('/api/auth/me', async (req): Promise<AuthMe> => {
    const user = await readSession(req);
    return {
      authenticated: user !== null,
      authRequired: await users.authRequired(),
      user: user ? await users.session(user.key) : null,
      recovery: await recovery.available(),
    };
  });

  app.post('/api/auth/login', async (req, reply) => {
    if (!(await users.authRequired())) return { ok: true };
    if (limited(req, reply)) return reply;
    const body = z.object({ username: z.string().max(64).default(''), password: z.string().max(200).default('') }).parse(req.body ?? {});
    let user;
    try {
      user = await users.verifyLogin(body.username, body.password);
    } catch (err) {
      if (err instanceof UserError) return reply.code(err.status).send({ error: err.message });
      throw err;
    }
    if (!user) {
      failed(req);
      return reply.code(401).send({ error: body.username.trim() ? '用户名或密码错误' : '密码错误' });
    }
    fails.delete(req.ip);
    await users.touchLogin(user.key);
    issue(reply, user.key, user.sessionVersion);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (_req, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/invite/:code', async (req) => {
    const { code } = z.object({ code: z.string().min(1).max(40) }).parse(req.params);
    return users.checkInvite(code);
  });

  app.post('/api/auth/register', async (req, reply) => {
    if (limited(req, reply)) return reply;
    const body = z
      .object({
        code: z.string().min(1).max(40),
        username: z.string().min(1).max(64),
        password: z.string().max(200),
        displayName: z.string().max(40).optional(),
      })
      .parse(req.body);
    try {
      const user = await users.register(body);
      issue(reply, user.key, user.sessionVersion);
      return reply.code(201).send({ ok: true });
    } catch (err) {
      // 邀请码不对算一次失败，防止枚举
      if (err instanceof UserError && /邀请码/.test(err.message)) failed(req);
      throw err;
    }
  });

  // ---------- 找回密码 ----------
  // 每次申请都计入 IP 的失败次数，防止被用来给别人邮箱刷邮件
  app.post('/api/auth/forgot', async (req, reply) => {
    if (limited(req, reply)) return reply;
    const body = z.object({ login: z.string().max(200) }).parse(req.body ?? {});
    failed(req);
    await recovery.request(body.login);
    return { ok: true };
  });

  app.post('/api/auth/reset', async (req, reply) => {
    if (limited(req, reply)) return reply;
    const body = z.object({ login: z.string().max(200), code: z.string().max(20), password: z.string().max(200) }).parse(req.body ?? {});
    try {
      const done = await recovery.reset(body.login, body.code, body.password);
      fails.delete(req.ip);
      await users.touchLogin(done.key);
      issue(reply, done.key, done.version);
      return { ok: true };
    } catch (err) {
      if (err instanceof UserError && err.message.startsWith('验证码')) failed(req);
      throw err;
    }
  });

  // ---------- 自己的账号 ----------
  app.patch('/api/account', async (req) => {
    const body = z
      .object({
        displayName: z.string().max(40).optional(),
        username: z.string().max(64).optional(),
        timezone: z.string().max(64).nullable().optional(),
        hiddenCategories: z.array(z.string().max(20)).max(20).optional(),
      })
      .parse(req.body);
    return users.updateProfile(req.userKey, body);
  });

  app.post('/api/account/password', async (req, reply) => {
    const body = z.object({ current: z.string().max(200).default(''), next: z.string().max(200) }).parse(req.body);
    const version = await users.changePassword(req.userKey, body.current, body.next);
    // 这台设备保持登录，其他设备退出
    issue(reply, req.userKey, version);
    return { ok: true };
  });

  app.post('/api/account/logout-others', async (req, reply) => {
    const version = await users.bumpSession(req.userKey);
    issue(reply, req.userKey, version);
    return { ok: true };
  });
}
