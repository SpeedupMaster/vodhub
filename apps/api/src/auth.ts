import type { AuthMe, LoginResult, SessionItem, TwoFactorLoginResult, UserRole } from '@vodhub/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { TtlLruCache } from './lib/lru.ts';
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
const FAILS_MAX_ENTRIES = 10_000;
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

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

function normalizeHost(host: string, protocol: string): string {
  try {
    return new URL(`${protocol}//${host}`).host.toLowerCase();
  } catch {
    return host.toLowerCase();
  }
}

function parsePublicHost(publicUrl?: string | null): string | null {
  if (!publicUrl) return null;
  try {
    return new URL(publicUrl).host.toLowerCase();
  } catch {
    return null;
  }
}

export interface AuthDeps {
  users: UsersService;
  secureCookie: boolean;
  recovery: RecoveryService;
  sessions: SessionsService;
  twoFactor: TwoFactorService;
  /** 对外站点地址（用于同源 CSRF 校验允许的 host） */
  publicUrl?: string | null;
  /** 可选时钟函数（测试用） */
  now?: () => number;
}

/**
 * 登录与会话。cookie 内容为 `<userKey>.<签发时间>.<sessionVersion>.<登录记录 id>`（签名）：
 * 改密码、停用账号、“退出所有设备”都会让 sessionVersion 加一，旧 cookie 立即失效；
 * 在“登录设备”里退出某台设备会删掉它的登录记录（M10）。M9 及以前的 cookie 没有记录 id，第一次请求时补上。
 */
export function registerAuth(app: FastifyInstance, deps: AuthDeps) {
  const { users, secureCookie, recovery, sessions, twoFactor } = deps;
  const nowFn = deps.now ?? Date.now;
  const publicHost = parsePublicHost(deps.publicUrl);

  const ipFails = new TtlLruCache<string, number>({ maxSize: FAILS_MAX_ENTRIES, ttlMs: LOCK_MS, now: nowFn });
  const ipRegistrations = new TtlLruCache<string, number>({ maxSize: FAILS_MAX_ENTRIES, ttlMs: LOCK_MS, now: nowFn });
  const accountFails = new TtlLruCache<string, number>({ maxSize: FAILS_MAX_ENTRIES, ttlMs: LOCK_MS, now: nowFn });
  const pendingFails = new TtlLruCache<string, number>({ maxSize: FAILS_MAX_ENTRIES, ttlMs: PENDING_MS, now: nowFn });

  app.decorateRequest('userKey', '');
  app.decorateRequest('userRole', 'user');
  app.decorateRequest('sessionId', '');

  const deviceOf = (req: FastifyRequest) => ({ ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '') });

  const setSessionCookie = (reply: FastifyReply, key: string, version: number, sid: string, issued = nowFn()) => {
    reply.setCookie(SESSION_COOKIE, `${key}.${issued}.${version}.${sid}`, {
      signed: true,
      httpOnly: true,
      sameSite: 'lax',
      secure: secureCookie,
      path: '/',
      maxAge: Math.max(1, Math.round((issued + SESSION_DAYS * 86400_000 - nowFn()) / 1000)),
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
    if (!key || !issued || nowFn() - Number(issued) > SESSION_DAYS * 86400_000) return null;
    const user = await users.byKey(key);
    // M5 及以前的 cookie 没有版本号，视为 1
    if (!user || user.disabled || user.sessionVersion !== Number(ver ?? 1)) return null;
    if (sid) return (await sessions.touch(sid, key, req.ip)) ? { user, sid } : null;
    const created = await sessions.create(key, user.sessionVersion, deviceOf(req));
    setSessionCookie(reply, key, user.sessionVersion, created, Number(issued));
    return { user, sid: created };
  };

  /** 非幂等 /api/* 请求同源 CSRF 守卫 */
  const isCrossSite = (req: FastifyRequest): boolean => {
    if (!MUTATING_METHODS.has(req.method.toUpperCase())) return false;
    const sfs = String(req.headers['sec-fetch-site'] ?? '').trim().toLowerCase();
    if (sfs === 'cross-site') return true;
    const originHeader = req.headers.origin;
    if (typeof originHeader !== 'string' || !originHeader.trim()) return false;
    let originUrl: URL;
    try {
      originUrl = new URL(originHeader.trim());
    } catch {
      return true;
    }
    const originHost = originUrl.host.toLowerCase();
    if (publicHost && originHost === publicHost) return false;
    const rawHost = String(req.headers.host ?? req.host ?? req.hostname ?? '').trim();
    if (rawHost) {
      if (originHost === normalizeHost(rawHost, originUrl.protocol)) return false;
      if (originHost === normalizeHost(rawHost, `${req.protocol}:`)) return false;
    }
    const reqHostname = req.hostname.toLowerCase();
    if (reqHostname && originHost === reqHostname) return false;
    return true;
  };

  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    if (isCrossSite(req)) return reply.code(403).send({ error: '禁止跨站请求' });
    if (isPublic(req.url)) return;
    const s = await readSession(req, reply);
    if (!s?.user) return reply.code(401).send({ error: '未登录' });
    req.userKey = s.user.key;
    req.userRole = s.user.role;
    req.sessionId = s.sid;
    if (req.url.startsWith('/api/admin/') && s.user.role !== 'admin') return reply.code(403).send({ error: '需要管理员权限' });
  });

  // ---------- 两步验证的临时凭证 ----------
  const setPending = (reply: FastifyReply, key: string, version: number) => {
    const tid = randomBytes(8).toString('base64url');
    reply.setCookie(PENDING_COOKIE, `${key}.${nowFn()}.${version}.${tid}`, {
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
    const [key, issued, ver, tid] = un.value.split('.');
    if (!key || nowFn() - Number(issued) > PENDING_MS) return null;
    const tokenId = tid || un.value;
    if ((pendingFails.get(tokenId) ?? 0) >= MAX_FAILS) return null;
    const user = await users.byKey(key);
    if (!user || user.disabled || user.sessionVersion !== Number(ver)) return null;
    return { user, tokenId };
  };
  const clearPending = (reply: FastifyReply) => reply.clearCookie(PENDING_COOKIE, { path: '/api/auth' });

  /** 归一化账号限流键（留空代表站长 owner） */
  const accountKey = (username: string) => username.trim().toLowerCase() || OWNER;

  /** 登录 / 注册失败次数限制（按 IP 与可选账号维度） */
  const limited = (req: FastifyRequest, reply: FastifyReply, acct?: string) => {
    if ((ipFails.get(req.ip) ?? 0) >= MAX_FAILS) {
      void reply.code(429).send({ error: '尝试次数过多，请 15 分钟后再试' });
      return true;
    }
    if (acct && (accountFails.get(acct) ?? 0) >= MAX_FAILS) {
      void reply.code(429).send({ error: '该账号尝试次数过多，请 15 分钟后再试' });
      return true;
    }
    return false;
  };
  const failed = (req: FastifyRequest, acct?: string) => {
    ipFails.set(req.ip, (ipFails.get(req.ip) ?? 0) + 1);
    if (acct) accountFails.set(acct, (accountFails.get(acct) ?? 0) + 1);
  };
  const clearAccountFails = (username: string, key?: string) => {
    accountFails.delete(accountKey(username));
    if (key === OWNER) accountFails.delete(OWNER);
  };

  app.get('/api/auth/me', async (req, reply): Promise<AuthMe> => {
    const user = (await readSession(req, reply))?.user ?? null;
    const authRequired = await users.authRequired();
    return {
      authenticated: user !== null,
      authRequired,
      user: user ? await users.session(user.key) : null,
      recovery: await recovery.available(),
      registrationOpen: authRequired && (await users.registrationOpen()),
    };
  });

  app.post('/api/auth/login', async (req, reply) => {
    if (!(await users.authRequired())) return { ok: true };
    if (limited(req, reply)) return reply;
    const body = z.object({ username: z.string().max(64).default(''), password: z.string().max(200).default('') }).parse(req.body ?? {});
    const acct = accountKey(body.username);
    if (limited(req, reply, acct)) return reply;
    let user;
    try {
      user = await users.verifyLogin(body.username, body.password);
    } catch (err) {
      if (err instanceof UserError) return reply.code(err.status).send({ error: err.message });
      throw err;
    }
    if (!user) {
      failed(req, acct);
      return reply.code(401).send({ error: body.username.trim() ? '用户名或密码错误' : '密码错误' });
    }
    if (user.totpEnabledAt) {
      // 密码对了，还要验证码；失败次数不清零
      setPending(reply, user.key, user.sessionVersion);
      return { ok: true, twoFactor: true } satisfies LoginResult;
    }
    ipFails.delete(req.ip);
    clearAccountFails(body.username, user.key);
    await users.touchLogin(user.key);
    await issue(req, reply, user.key, user.sessionVersion);
    return { ok: true } satisfies LoginResult;
  });

  app.post('/api/auth/login/2fa', async (req, reply) => {
    if (limited(req, reply)) return reply;
    const body = z.object({ code: z.string().max(40) }).parse(req.body ?? {});
    const pending = await readPending(req);
    if (!pending) {
      clearPending(reply);
      return reply.code(401).send({ error: '登录已超时，请重新输入密码' });
    }
    const { user, tokenId } = pending;
    const how = await twoFactor.check(user.key, body.code);
    if (!how) {
      failed(req);
      const tokenAttempts = (pendingFails.get(tokenId) ?? 0) + 1;
      pendingFails.set(tokenId, tokenAttempts);
      if (tokenAttempts >= MAX_FAILS) {
        clearPending(reply);
        return reply.code(401).send({ error: '验证码输错次数过多，请重新输入密码' });
      }
      return reply.code(401).send({ error: '验证码不对' });
    }
    ipFails.delete(req.ip);
    pendingFails.delete(tokenId);
    clearAccountFails(user.username, user.key);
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
        code: z.string().trim().max(40).optional(),
        username: z.string().min(1).max(64),
        password: z.string().max(200),
        displayName: z.string().max(40).optional(),
      })
      .parse(req.body);
    const code = body.code?.trim();
    let reservedOpenSlot = false;
    try {
      if (!code) {
        // 同步占位，防止同 IP 并发突发请求在 scrypt 完成前绕过限流
        const cur = ipRegistrations.get(req.ip) ?? 0;
        if (cur >= MAX_FAILS) {
          return reply.code(429).send({ error: '注册过于频繁，请 15 分钟后再试' });
        }
        ipRegistrations.set(req.ip, cur + 1);
        reservedOpenSlot = true;
        const user = await users.registerOpen({
          username: body.username,
          password: body.password,
          displayName: body.displayName,
        });
        await issue(req, reply, user.key, user.sessionVersion);
        return reply.code(201).send({ ok: true });
      }
      const user = await users.register({ ...body, code });
      await issue(req, reply, user.key, user.sessionVersion);
      return reply.code(201).send({ ok: true });
    } catch (err) {
      if (reservedOpenSlot) {
        const left = (ipRegistrations.get(req.ip) ?? 1) - 1;
        if (left <= 0) ipRegistrations.delete(req.ip);
        else ipRegistrations.set(req.ip, left);
      }
      // 开放注册下的业务拒绝（含重复用户名枚举/未开放）或邀请码错误计入 IP 失败限流
      if (err instanceof UserError && (!code || /邀请码/.test(err.message))) failed(req);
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
      ipFails.delete(req.ip);
      const resetUser = await users.byKey(done.key);
      if (resetUser) clearAccountFails(resetUser.username, resetUser.key);
      // 邮箱只能证明“是本人的邮箱”，开了两步验证的账号还要输入验证码才能登录
      if (resetUser?.totpEnabledAt) {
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
      ipFails.delete(req.ip);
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
