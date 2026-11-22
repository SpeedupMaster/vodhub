import type { AuthMe, LoginResult, SessionItem, TwoFactorLoginResult, UserRole } from '@vodhub/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { RecoveryService } from './services/recovery.ts';
import { SESSION_DAYS, type SessionsService } from './services/sessions.ts';
import type { TwoFactorService } from './services/twofactor.ts';
import { OWNER, UserError, type UsersService } from './services/users.ts';

export { OWNER };

export const SESSION_COOKIE = 'vh_session';
/** 密码对了、还差两步验证码时的临时凭证（5 分钟） */
export const PENDING_COOKIE = 'vh_2fa';
const PENDING_MS = 5 * 60_000;
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;

declare module 'fastify' {
  interface FastifyRequest {
    userKey: string;
    userRole: UserRole;
    /** 当前登录记录的 id（免密码模式下为空） */
    sessionId: string;
  }
}

/** 不需要登录的接口 */
const PUBLIC = new Set([
  '/api/health',
  '/api/auth/me',
  '/api/auth/login',
  '/api/auth/login/2fa',
  '/api/auth/logout',
  '/api/auth/register',
  '/api/auth/forgot',
  '/api/auth/reset',
]);
const isPublic = (url: string) => {
  const path = url.split('?')[0]!;
  return PUBLIC.has(path) || path.startsWith('/api/auth/invite/');
};

export interface AuthDeps {
  users: UsersService;
  secureCookie: boolean;
  recovery: RecoveryService;
  sessions: SessionsService;
  twoFactor: TwoFactorService;
}

/**
 * 登录与会话。cookie 内容为 `<userKey>.<签发时间>.<sessionVersion>.<登录记录 id>`（签名）：
 * 改密码、停用账号、“退出所有设备”都会让 sessionVersion 加一，旧 cookie 立即失效；
 * 在“登录设备”里退出某台设备会删掉它的登录记录（M10）。M9 及以前的 cookie 没有记录 id，第一次请求时补上。
 */
export function registerAuth(app: FastifyInstance, deps: AuthDeps) {
  const { users, secureCookie, recovery, sessions, twoFactor } = deps;
  const fails = new Map<string, { count: number; until: number }>();

  app.decorateRequest('userKey', '');
  app.decorateRequest('userRole', 'user');
  app.decorateRequest('sessionId', '');

  const deviceOf = (req: FastifyRequest) => ({ ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '') });

  const setSessionCookie = (reply: FastifyReply, key: string, version: number, sid: string, issued = Date.now()) => {
    reply.setCookie(SESSION_COOKIE, `${key}.${issued}.${version}.${sid}`, {
      signed: true,
      httpOnly: true,
      sameSite: 'lax',
      secure: secureCookie,
      path: '/',
      maxAge: Math.max(1, Math.round((issued + SESSION_DAYS * 86400_000 - Date.now()) / 1000)),
    });
  };

  /** 新登录：建一条登录记录并发 cookie */
  const issue = async (req: FastifyRequest, reply: FastifyReply, key: string, version: number) => {
    const sid = await sessions.create(key, version, deviceOf(req));
    setSessionCookie(reply, key, version, sid);
    return sid;
  };

  /** 当前设备保持登录、其他设备退出（改密码、退出其他设备后版本号变了） */
  const keepCurrent = async (req: FastifyRequest, reply: FastifyReply, version: number) => {
    if (req.sessionId) {
      await sessions.rebind(req.sessionId, version);
      await sessions.revokeOthers(req.userKey, req.sessionId);
      setSessionCookie(reply, req.userKey, version, req.sessionId);
    } else {
      await sessions.revokeOthers(req.userKey, null);
      await issue(req, reply, req.userKey, version);
    }
  };

  /**
   * 免密码模式返回站长；否则校验 cookie，返回有效的账号和登录记录 id。
   * 旧 cookie（没有记录 id）补建一条记录、换发 cookie，过期时间不变。
   */
  const readSession = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!(await users.authRequired())) return { user: await users.byKey(OWNER), sid: '' };
    const raw = req.cookies[SESSION_COOKIE];
    if (!raw) return null;
    const un = req.unsignCookie(raw);
    if (!un.valid || !un.value) return null;
    const [key, issued, ver, sid] = un.value.split('.');
    if (!key || !issued || Date.now() - Number(issued) > SESSION_DAYS * 86400_000) return null;
    const user = await users.byKey(key);
    // M5 及以前的 cookie 没有版本号，视为 1
    if (!user || user.disabled || user.sessionVersion !== Number(ver ?? 1)) return null;
    if (sid) return (await sessions.touch(sid, key, req.ip)) ? { user, sid } : null;
    const created = await sessions.create(key, user.sessionVersion, deviceOf(req));
    setSessionCookie(reply, key, user.sessionVersion, created, Number(issued));
    return { user, sid: created };
  };

  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/') || isPublic(req.url)) return;
    const s = await readSession(req, reply);
    if (!s?.user) return reply.code(401).send({ error: '未登录' });
    req.userKey = s.user.key;
    req.userRole = s.user.role;
    req.sessionId = s.sid;
    if (req.url.startsWith('/api/admin/') && s.user.role !== 'admin') return reply.code(403).send({ error: '需要管理员权限' });
  });

  // ---------- 两步验证的临时凭证 ----------
  const setPending = (reply: FastifyReply, key: string, version: number) => {
    reply.setCookie(PENDING_COOKIE, `${key}.${Date.now()}.${version}`, {
      signed: true,
      httpOnly: true,
      sameSite: 'strict',
      secure: secureCookie,
      path: '/api/auth',
      maxAge: PENDING_MS / 1000,
    });
  };
  const readPending = async (req: FastifyRequest) => {
    const raw = req.cookies[PENDING_COOKIE];
    const un = raw ? req.unsignCookie(raw) : null;
    if (!un?.valid || !un.value) return null;
    const [key, issued, ver] = un.value.split('.');
    if (!key || Date.now() - Number(issued) > PENDING_MS) return null;
    const user = await users.byKey(key);
    if (!user || user.disabled || user.sessionVersion !== Number(ver)) return null;
    return user;
  };
  const clearPending = (reply: FastifyReply) => reply.clearCookie(PENDING_COOKIE, { path: '/api/auth' });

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

  app.get('/api/auth/me', async (req, reply): Promise<AuthMe> => {
    const user = (await readSession(req, reply))?.user ?? null;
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
    if (user.totpEnabledAt) {
      // 密码对了，还要验证码；失败次数不清零
      setPending(reply, user.key, user.sessionVersion);
      return { ok: true, twoFactor: true } satisfies LoginResult;
    }
    fails.delete(req.ip);
    await users.touchLogin(user.key);
    await issue(req, reply, user.key, user.sessionVersion);
    return { ok: true } satisfies LoginResult;
  });

  app.post('/api/auth/login/2fa', async (req, reply) => {
    if (limited(req, reply)) return reply;
    const body = z.object({ code: z.string().max(40) }).parse(req.body ?? {});
    const user = await readPending(req);
    if (!user) return reply.code(401).send({ error: '登录已超时，请重新输入密码' });
    const how = await twoFactor.check(user.key, body.code);
    if (!how) {
      failed(req);
      return reply.code(401).send({ error: '验证码不对' });
    }
    fails.delete(req.ip);
    clearPending(reply);
    await users.touchLogin(user.key);
    await issue(req, reply, user.key, user.sessionVersion);
    const left = (await twoFactor.status(user.key)).recoveryLeft;
    return { ok: true, usedRecovery: how === 'recovery', recoveryLeft: left } satisfies TwoFactorLoginResult;
  });

  app.post('/api/auth/logout', async (req, reply) => {
    // 退出时删掉这台设备的登录记录（cookie 无效也照样清掉）
    const raw = req.cookies[SESSION_COOKIE];
    const un = raw ? req.unsignCookie(raw) : null;
    const [key, , , sid] = un?.valid && un.value ? un.value.split('.') : [];
    if (key && sid) await sessions.revoke(key, sid);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    clearPending(reply);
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
      await issue(req, reply, user.key, user.sessionVersion);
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
      // 邮箱只能证明“是本人的邮箱”，开了两步验证的账号还要输入验证码才能登录
      if ((await users.byKey(done.key))?.totpEnabledAt) {
        setPending(reply, done.key, done.version);
        return { ok: true, twoFactor: true } satisfies LoginResult;
      }
      await users.touchLogin(done.key);
      await issue(req, reply, done.key, done.version);
      return { ok: true } satisfies LoginResult;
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
    await keepCurrent(req, reply, version);
    return { ok: true };
  });

  app.post('/api/account/logout-others', async (req, reply) => {
    const version = await users.bumpSession(req.userKey);
    await keepCurrent(req, reply, version);
    return { ok: true };
  });

  // ---------- 登录设备（M10） ----------
  app.get('/api/account/sessions', async (req): Promise<SessionItem[]> => {
    if (!(await users.authRequired())) return [];
    return sessions.list(req.userKey, req.sessionId || null);
  });

  app.delete('/api/account/sessions/:id', async (req, reply) => {
    const { id } = z.object({ id: z.string().min(1).max(64) }).parse(req.params);
    if (!(await sessions.revoke(req.userKey, id))) return reply.code(404).send({ error: '这台设备已经退出了' });
    if (id === req.sessionId) reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true, self: id === req.sessionId };
  });

  // ---------- 两步验证（M10） ----------
  /** 密码或验证码输错也计入 IP 失败次数，防止登录后暴力试验证码 */
  const guarded = async <T>(req: FastifyRequest, reply: FastifyReply, fn: () => Promise<T>): Promise<T | FastifyReply> => {
    if (limited(req, reply)) return reply;
    try {
      const out = await fn();
      fails.delete(req.ip);
      return out;
    } catch (err) {
      if (err instanceof UserError && /验证码不对|密码不对/.test(err.message)) failed(req);
      throw err;
    }
  };

  app.get('/api/account/2fa', (req) => twoFactor.status(req.userKey));

  app.post('/api/account/2fa/setup', async (req, reply) => {
    const body = z.object({ password: z.string().max(200) }).parse(req.body ?? {});
    return guarded(req, reply, () => twoFactor.begin(req.userKey, body.password));
  });

  app.post('/api/account/2fa/enable', async (req, reply) => {
    const body = z.object({ code: z.string().max(20) }).parse(req.body ?? {});
    return guarded(req, reply, async () => ({ codes: await twoFactor.enable(req.userKey, body.code) }));
  });

  app.post('/api/account/2fa/disable', async (req, reply) => {
    const body = z.object({ password: z.string().max(200), code: z.string().max(40) }).parse(req.body ?? {});
    return guarded(req, reply, async () => {
      await twoFactor.disable(req.userKey, body.password, body.code);
      return { ok: true };
    });
  });

  app.post('/api/account/2fa/recovery', async (req, reply) => {
    const body = z.object({ code: z.string().max(20) }).parse(req.body ?? {});
    return guarded(req, reply, async () => ({ codes: await twoFactor.regenerate(req.userKey, body.code) }));
  });
}
