import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { AdminCreateUserResult, SessionUser, UserAdminItem, UserRole, UsersOverview } from '@vodhub/shared';
import { addDays, isTimeZone, serverTimeZone, zonedDate } from '@vodhub/shared';
import { and, count, eq, gte, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import {
  categories,
  emailCodes,
  favoriteFolders,
  favorites,
  keywordSubs,
  notifications,
  notifyPrefs,
  pushChannels,
  subscriptions,
  userSessions,
  users,
  videoPrefs,
  watchDays,
  watchHistory,
} from '../db/schema.ts';
import { AppError } from '../errors.ts';
import type { SettingsService } from './settings.ts';

/** 站长账号的 key：M1–M5 的数据都记在它名下 */
export const OWNER = 'owner';

const scryptAsync = promisify(scrypt) as (
  pw: string,
  salt: Buffer,
  len: number,
  opts: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEY_LEN = 32;

export const USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{1,31}$/;
export const PASSWORD_MIN = 8;

export class UserError extends AppError {}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, KEY_LEN, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), hash.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, salt, hash] = stored.split('$');
  if (algo !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const got = await scryptAsync(password, Buffer.from(salt, 'base64url'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT.maxmem,
  });
  return got.length === expected.length && timingSafeEqual(got, expected);
}

const sha = (s: string) => createHash('sha256').update(s).digest();
const sameSecret = (a: string, b: string) => timingSafeEqual(sha(a), sha(b));

/** 给管理员重置密码或手动建号时生成的临时密码 */
function tempPassword() {
  return randomBytes(9).toString('base64url');
}

export function validPassword(pw: string) {
  if (pw.length < PASSWORD_MIN) throw new UserError(`密码至少 ${PASSWORD_MIN} 位`);
  if (pw.length > 128) throw new UserError('密码太长');
}

export function normUsername(name: string) {
  const u = name.trim().toLowerCase();
  if (!USERNAME_RE.test(u)) throw new UserError('用户名为 2–32 位小写字母、数字或 _ . -，以字母或数字开头');
  return u;
}

type UserRow = typeof users.$inferSelect;

/** 关闭两步验证时清空的字段 */
export const NO_2FA = {
  totpSecret: null,
  totpPending: null,
  totpEnabledAt: null,
  totpLastStep: null,
  recoveryCodes: [] as string[],
};

export interface UsersOptions {
  /** SITE_PASSWORD：站长没设置自己的密码时用它登录 */
  sitePassword: string;
  /** 启动时清掉站长在数据库里的密码，恢复用 SITE_PASSWORD 登录（忘记密码时用） */
  resetOwnerPassword?: boolean;
  settings?: SettingsService;
  now?: () => number;
}

/**
 * 账号、登录校验与邀请码。
 *
 * 免密码模式：没设 SITE_PASSWORD、也没有任何账号设置了密码时，所有访问者都是站长（M1–M5 的行为）。
 * 站长设置密码或配置 SITE_PASSWORD 后进入登录模式，可以用邀请码添加其他账号。
 */
export class UsersService {
  private cache: Map<string, UserRow> | null = null;
  private readonly now: () => number;

  constructor(
    private readonly db: Db,
    private readonly opts: UsersOptions,
  ) {
    this.now = opts.now ?? Date.now;
  }

  /** 确保站长账号存在；需要时清掉站长密码 */
  async init(log?: { warn: (msg: string) => void }) {
    await this.db
      .insert(users)
      .values({ key: OWNER, username: 'owner', displayName: '站长', role: 'admin' })
      .onConflictDoNothing({ target: users.key });
    if (this.opts.resetOwnerPassword) {
      await this.db
        .update(users)
        .set({
          passwordHash: null,
          disabled: false,
          role: 'admin',
          sessionVersion: sql`${users.sessionVersion} + 1`,
          ...NO_2FA,
        })
        .where(eq(users.key, OWNER));
      log?.warn(
        this.opts.sitePassword
          ? '已按 RESET_OWNER_PASSWORD 清除站长密码和两步验证：现在用 SITE_PASSWORD 登录，登录后请重新设置密码并去掉这个环境变量'
          : '已按 RESET_OWNER_PASSWORD 清除站长密码和两步验证：没有设置 SITE_PASSWORD 且没有其他账号有密码时会进入免密码模式',
      );
    }
    this.cache = null;
  }

  private async all(): Promise<Map<string, UserRow>> {
    if (!this.cache) {
      const rows = await this.db.select().from(users);
      this.cache = new Map(rows.map((u) => [u.key, u]));
    }
    return this.cache;
  }

  private invalidate() {
    this.cache = null;
  }

  /** 别的服务直接改了 users 表之后调用 */
  reload() {
    this.invalidate();
  }

  /** 校验自己的密码（开关两步验证等敏感操作前）；站长没设密码时用 SITE_PASSWORD */
  async checkPassword(key: string, password: string): Promise<boolean> {
    const u = await this.byKey(key);
    if (!u) return false;
    if (u.passwordHash) return verifyPassword(password, u.passwordHash);
    if (u.key === OWNER && this.opts.sitePassword) return sameSecret(password, this.opts.sitePassword);
    return false;
  }

  async byKey(key: string): Promise<UserRow | null> {
    return (await this.all()).get(key) ?? null;
  }

  /** 按用户名找账号（找回密码用） */
  findByUsername(name: string) {
    return this.byUsername(name);
  }

  private async byUsername(name: string): Promise<UserRow | null> {
    const u = name.trim().toLowerCase();
    for (const row of (await this.all()).values()) if (row.username === u) return row;
    return null;
  }

  /** 需要登录：设置了 SITE_PASSWORD，或者有账号设置了密码 */
  async authRequired(): Promise<boolean> {
    if (this.opts.sitePassword) return true;
    for (const u of (await this.all()).values()) if (u.passwordHash) return true;
    return false;
  }

  get sitePasswordSet() {
    return this.opts.sitePassword.length > 0;
  }

  /** 是否开启开放注册（仅持久化开关值；真正生效还需 authRequired === true） */
  async registrationOpen(): Promise<boolean> {
    if (!this.opts.settings) return false;
    return (await this.opts.settings.registration()).enabled;
  }

  /** 管理员切换站点用户注册开关；免密码模式下禁止开启 */
  async setRegistrationOpen(enabled: boolean): Promise<{ enabled: boolean }> {
    if (enabled && !(await this.authRequired())) {
      throw new UserError('免密码模式下不能开启注册：请先给站长设置密码');
    }
    if (!this.opts.settings) return { enabled: false };
    return this.opts.settings.setRegistration(enabled);
  }

  /** 生效的时区 */
  async timezone(key: string): Promise<string> {
    const tz = (await this.byKey(key))?.timezone;
    return tz && isTimeZone(tz) ? tz : serverTimeZone();
  }

  /** 隐藏的分类 slug */
  async hiddenCategories(key: string): Promise<string[]> {
    return (await this.byKey(key))?.hiddenCategories ?? [];
  }

  async adminKeys(): Promise<string[]> {
    return [...(await this.all()).values()].filter((u) => u.role === 'admin' && !u.disabled).map((u) => u.key);
  }

  async session(key: string): Promise<SessionUser | null> {
    const u = await this.byKey(key);
    if (!u) return null;
    return {
      key: u.key,
      username: u.username,
      displayName: u.displayName || u.username,
      role: u.role,
      owner: u.key === OWNER,
      timezone: u.timezone && isTimeZone(u.timezone) ? u.timezone : serverTimeZone(),
      timezoneSet: !!u.timezone,
      hasPassword: !!u.passwordHash,
      hiddenCategories: u.hiddenCategories,
      twoFactor: !!u.totpEnabledAt,
    };
  }

  /** 登录：用户名留空视为站长（兼容只输密码的旧登录方式） */
  async verifyLogin(username: string, password: string): Promise<UserRow | null> {
    const u = username.trim() ? await this.byUsername(username) : await this.byKey(OWNER);
    if (!u) {
      // 不存在的用户也做一次哈希，避免按耗时猜用户名
      await hashPassword(password);
      return null;
    }
    let ok = false;
    if (u.passwordHash) ok = await verifyPassword(password, u.passwordHash);
    else if (u.key === OWNER && this.opts.sitePassword) ok = sameSecret(password, this.opts.sitePassword);
    if (!ok) return null;
    if (u.disabled) throw new UserError('这个账号已被停用', 403);
    return u;
  }

  async touchLogin(key: string) {
    await this.db
      .update(users)
      .set({ lastLoginAt: new Date(this.now()) })
      .where(eq(users.key, key));
    this.invalidate();
  }

  // ---------------------------------------------------------------- 自己的账号

  async updateProfile(
    key: string,
    patch: { displayName?: string; username?: string; timezone?: string | null; hiddenCategories?: string[] },
  ) {
    const set: Partial<UserRow> = {};
    if (patch.displayName !== undefined) {
      const d = patch.displayName.trim();
      if (d.length > 20) throw new UserError('显示名最多 20 个字');
      set.displayName = d;
    }
    if (patch.username !== undefined) {
      const u = normUsername(patch.username);
      const other = await this.byUsername(u);
      if (other && other.key !== key) throw new UserError('这个用户名已经有人用了');
      set.username = u;
    }
    if (patch.timezone !== undefined) {
      if (patch.timezone !== null && !isTimeZone(patch.timezone)) throw new UserError('时区无效');
      set.timezone = patch.timezone;
    }
    if (patch.hiddenCategories !== undefined) {
      const known = new Set((await this.db.select({ slug: categories.slug }).from(categories)).map((c) => c.slug));
      const hidden = [...new Set(patch.hiddenCategories)];
      if (hidden.some((s) => !known.has(s))) throw new UserError('分类不存在');
      if (known.size > 0 && hidden.length >= known.size) throw new UserError('至少保留一个分类');
      set.hiddenCategories = hidden;
    }
    if (Object.keys(set).length) await this.db.update(users).set(set).where(eq(users.key, key));
    this.invalidate();
    return this.session(key);
  }

  /**
   * 修改自己的密码。已有密码时要验证当前密码；站长还没设密码时验证 SITE_PASSWORD（免密码模式下不用验证）。
   * 返回新的 sessionVersion（调用方据此重新签发 cookie，其他设备退出登录）。
   */
  async changePassword(key: string, current: string, next: string): Promise<number> {
    const u = await this.byKey(key);
    if (!u) throw new UserError('账号不存在', 404);
    validPassword(next);
    if (u.passwordHash) {
      if (!(await verifyPassword(current, u.passwordHash))) throw new UserError('当前密码不对');
    } else if (u.key === OWNER && this.opts.sitePassword) {
      if (!sameSecret(current, this.opts.sitePassword)) throw new UserError('当前密码（SITE_PASSWORD）不对');
    }
    return this.setPassword(key, next);
  }

  private async setPassword(key: string, password: string) {
    const [row] = await this.db
      .update(users)
      .set({ passwordHash: await hashPassword(password), sessionVersion: sql`${users.sessionVersion} + 1` })
      .where(eq(users.key, key))
      .returning({ v: users.sessionVersion });
    this.invalidate();
    return row!.v;
  }

  /** 找回密码：验证码校验通过后直接设新密码，返回新的 sessionVersion */
  async resetPassword(key: string, password: string): Promise<number> {
    validPassword(password);
    return this.setPassword(key, password);
  }

  /** 退出所有设备：旧 cookie 全部失效，返回新的 sessionVersion */
  async bumpSession(key: string): Promise<number> {
    const [row] = await this.db
      .update(users)
      .set({ sessionVersion: sql`${users.sessionVersion} + 1` })
      .where(eq(users.key, key))
      .returning({ v: users.sessionVersion });
    this.invalidate();
    if (!row) throw new UserError('账号不存在', 404);
    return row.v;
  }

  // ---------------------------------------------------------------- 注册与管理员手动建号

  /** 开放注册：仅在登录模式且管理员开启注册开关时可用，固定创建普通成员 */
  async registerOpen(input: { username: string; password: string; displayName?: string }): Promise<UserRow> {
    if (!(await this.authRequired())) throw new UserError('站点处于免密码模式，不需要注册');
    if (!(await this.registrationOpen())) throw new UserError('站点当前未开放注册', 403);
    const username = normUsername(input.username);
    validPassword(input.password);
    const displayName = (input.displayName ?? '').trim();
    if (displayName.length > 20) throw new UserError('显示名最多 20 个字');
    if (await this.byUsername(username)) throw new UserError('这个用户名已经有人用了');
    const hash = await hashPassword(input.password);
    try {
      const [row] = await this.db
        .insert(users)
        .values({
          key: `u_${randomBytes(6).toString('hex')}`,
          username,
          displayName,
          passwordHash: hash,
          role: 'user',
          invitedBy: null,
          lastLoginAt: new Date(this.now()),
          createdAt: new Date(this.now()),
        })
        .returning();
      this.invalidate();
      return row!;
    } catch (err) {
      if (String((err as Error).message).includes('unique') || (err as { code?: string }).code === '23505') {
        throw new UserError('这个用户名已经有人用了');
      }
      throw err;
    }
  }

  /** 管理员手动创建账号；密码留空时自动生成一次性随机密码并返回 */
  async adminCreate(
    actorKey: string,
    input: { username: string; displayName?: string; password?: string; role?: UserRole },
  ): Promise<AdminCreateUserResult> {
    if (!(await this.authRequired())) throw new UserError('免密码模式下不能添加账号：请先给站长设置密码');
    const role: UserRole = input.role ?? 'user';
    if (role === 'admin' && actorKey !== OWNER) throw new UserError('只有站长能创建管理员', 403);
    const username = normUsername(input.username);
    const displayName = (input.displayName ?? '').trim();
    if (displayName.length > 20) throw new UserError('显示名最多 20 个字');
    const hasCustom = typeof input.password === 'string' && input.password.length > 0;
    let passwordToHash: string;
    let generatedPassword: string | null = null;
    if (hasCustom) {
      validPassword(input.password!);
      passwordToHash = input.password!;
    } else {
      generatedPassword = tempPassword();
      passwordToHash = generatedPassword;
    }
    if (await this.byUsername(username)) throw new UserError('这个用户名已经有人用了');
    const hash = await hashPassword(passwordToHash);
    try {
      const [row] = await this.db
        .insert(users)
        .values({
          key: `u_${randomBytes(6).toString('hex')}`,
          username,
          displayName,
          passwordHash: hash,
          role,
          invitedBy: actorKey,
          createdAt: new Date(this.now()),
        })
        .returning();
      this.invalidate();
      const overview = await this.overview();
      const user = overview.users.find((u) => u.key === row!.key)!;
      return { user, generatedPassword, overview };
    } catch (err) {
      if (String((err as Error).message).includes('unique') || (err as { code?: string }).code === '23505') {
        throw new UserError('这个用户名已经有人用了');
      }
      throw err;
    }
  }

  // ---------------------------------------------------------------- 管理

  async overview(): Promise<UsersOverview> {
    const all = [...(await this.all()).values()].sort(
      (a, b) => Number(b.key === OWNER) - Number(a.key === OWNER) || a.id - b.id,
    );
    const keys = all.map((u) => u.key);
    const countBy = async (table: typeof subscriptions | typeof watchHistory | typeof pushChannels) => {
      const rows = await this.db
        .select({ k: table.userKey, n: count() })
        .from(table)
        .where(inArray(table.userKey, keys))
        .groupBy(table.userKey);
      return new Map(rows.map((r) => [r.k, r.n]));
    };
    const since = addDays(zonedDate(this.now(), serverTimeZone()), -29);
    const [follows, history, channels, watched, sessions] = await Promise.all([
      countBy(subscriptions),
      countBy(watchHistory),
      countBy(pushChannels),
      this.db
        .select({ k: watchDays.userKey, s: sql<number>`coalesce(sum(${watchDays.seconds}), 0)::float8` })
        .from(watchDays)
        .where(and(inArray(watchDays.userKey, keys), gte(watchDays.day, since)))
        .groupBy(watchDays.userKey)
        .then((rows) => new Map(rows.map((r) => [r.k, Math.round(Number(r.s))]))),
      this.db
        .select({ k: userSessions.userKey, n: count() })
        .from(userSessions)
        .innerJoin(users, and(eq(users.key, userSessions.userKey), eq(users.sessionVersion, userSessions.version)))
        .where(gte(userSessions.createdAt, new Date(this.now() - 30 * 86400_000)))
        .groupBy(userSessions.userKey)
        .then((rows) => new Map(rows.map((r) => [r.k, r.n]))),
    ]);
    const nameOf = (key: string | null) => {
      if (!key) return null;
      const u = all.find((x) => x.key === key);
      return u ? u.displayName || u.username : null;
    };
    const list: UserAdminItem[] = all.map((u) => ({
      key: u.key,
      username: u.username,
      displayName: u.displayName || u.username,
      role: u.role,
      owner: u.key === OWNER,
      disabled: u.disabled,
      hasPassword: !!u.passwordHash,
      timezone: u.timezone,
      createdAt: u.createdAt.toISOString(),
      lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
      invitedBy: nameOf(u.invitedBy),
      follows: follows.get(u.key) ?? 0,
      history: history.get(u.key) ?? 0,
      channels: channels.get(u.key) ?? 0,
      watch30: watched.get(u.key) ?? 0,
      twoFactor: !!u.totpEnabledAt,
      sessions: sessions.get(u.key) ?? 0,
    }));

    return {
      authRequired: await this.authRequired(),
      sitePassword: this.sitePasswordSet,
      registrationOpen: await this.registrationOpen(),
      users: list,
    };
  }

  /** 只有站长能任免管理员；任何人都不能通过管理接口改站长和自己 */
  private async target(actorKey: string, key: string) {
    const u = await this.byKey(key);
    if (!u) throw new UserError('账号不存在', 404);
    if (u.key === OWNER) throw new UserError('站长账号不能在这里修改');
    if (u.key === actorKey) throw new UserError('不能在这里修改自己的账号，请到“账号”页面');
    if (u.role === 'admin' && actorKey !== OWNER) throw new UserError('只有站长能修改管理员', 403);
    return u;
  }

  async adminUpdate(
    actorKey: string,
    key: string,
    patch: { role?: UserRole; disabled?: boolean; displayName?: string },
  ) {
    await this.target(actorKey, key);
    if (patch.role === 'admin' && actorKey !== OWNER) throw new UserError('只有站长能设置管理员', 403);
    const set: Partial<UserRow> = {};
    if (patch.role) set.role = patch.role;
    if (patch.displayName !== undefined) {
      if (patch.displayName.trim().length > 20) throw new UserError('显示名最多 20 个字');
      set.displayName = patch.displayName.trim();
    }
    if (patch.disabled !== undefined) set.disabled = patch.disabled;
    const values = { ...set, ...(patch.disabled ? { sessionVersion: sql`${users.sessionVersion} + 1` } : {}) };
    if (Object.keys(values).length > 0) {
      await this.db.update(users).set(values).where(eq(users.key, key));
      this.invalidate();
    }
    return this.overview();
  }

  /** 重置为随机临时密码并返回（只显示一次）；该账号所有设备退出登录 */
  async adminResetPassword(actorKey: string, key: string): Promise<string> {
    await this.target(actorKey, key);
    const pw = tempPassword();
    await this.setPassword(key, pw);
    return pw;
  }

  /** 成员丢了手机又没有恢复码：管理员关掉他的两步验证，所有设备退出登录 */
  async adminResetTwoFactor(actorKey: string, key: string) {
    const u = await this.target(actorKey, key);
    if (!u.totpEnabledAt) throw new UserError('这个账号没有开启两步验证');
    await this.db
      .update(users)
      .set({ ...NO_2FA, sessionVersion: sql`${users.sessionVersion} + 1` })
      .where(eq(users.key, key));
    this.invalidate();
    return this.overview();
  }

  /** 删除账号和它的观看记录、追剧、通知、推送渠道等个人数据 */
  async adminDelete(actorKey: string, key: string) {
    await this.target(actorKey, key);
    await this.db.transaction(async (tx) => {
      for (const t of [
        watchHistory,
        videoPrefs,
        subscriptions,
        keywordSubs,
        notifications,
        emailCodes,
        pushChannels,
        notifyPrefs,
        favorites,
        favoriteFolders,
        watchDays,
        userSessions,
      ]) {
        await tx.delete(t).where(eq(t.userKey, key));
      }
      await tx.delete(users).where(eq(users.key, key));
    });
    this.invalidate();
  }
}
