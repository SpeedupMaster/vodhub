import type { SessionItem } from '@vodhub/shared';
import { deviceLabel } from '@vodhub/shared';
import { and, desc, eq, lt, ne, sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import type { Db } from '../db/client.ts';
import { userSessions, users } from '../db/schema.ts';
import { TtlLruCache } from '../lib/lru.ts';

export const SESSION_DAYS = 30;
/** 最后活动时间最多每 5 分钟写一次库 */
const TOUCH_EVERY_MS = 5 * 60_000;
const CACHE_MAX = 10_000;
const CACHE_TTL_MS = 30 * 60_000;

interface Cached {
  userKey: string;
  version: number;
  ip: string;
  /** 上次写 lastSeenAt 的时间 */
  wrote: number;
}

/**
 * 登录设备（M10）。单进程部署，查过的会话缓存在有界 LRU 内存里；退出某台设备时同时删缓存，立即生效。
 */
export class SessionsService {
  private readonly cache: TtlLruCache<string, Cached | null>;
  private readonly now: () => number;

  constructor(
    private readonly db: Db,
    now?: () => number,
  ) {
    this.now = now ?? Date.now;
    this.cache = new TtlLruCache<string, Cached | null>({ maxSize: CACHE_MAX, ttlMs: CACHE_TTL_MS, now: this.now });
  }

  async create(userKey: string, version: number, info: { ip: string; userAgent: string }): Promise<string> {
    const id = randomBytes(16).toString('base64url');
    const at = new Date(this.now());
    await this.db.insert(userSessions).values({
      id,
      userKey,
      version,
      ip: info.ip.slice(0, 64),
      userAgent: info.userAgent.slice(0, 400),
      createdAt: at,
      lastSeenAt: at,
    });
    this.cache.set(id, { userKey, version, ip: info.ip, wrote: this.now() });
    return id;
  }

  /** 会话还在（没被退出）就更新最后活动时间并返回 true */
  async touch(id: string, userKey: string, ip: string): Promise<boolean> {
    let c = this.cache.get(id);
    if (c === undefined) {
      const [row] = await this.db.select().from(userSessions).where(eq(userSessions.id, id));
      c = row ? { userKey: row.userKey, version: row.version, ip: row.ip, wrote: row.lastSeenAt.getTime() } : null;
      this.cache.set(id, c);
    }
    if (!c || c.userKey !== userKey) return false;
    const now = this.now();
    if (now - c.wrote >= TOUCH_EVERY_MS || c.ip !== ip) {
      c.wrote = now;
      c.ip = ip;
      await this.db
        .update(userSessions)
        .set({ lastSeenAt: new Date(now), ip: ip.slice(0, 64) })
        .where(eq(userSessions.id, id));
    }
    return true;
  }

  /** 这个账号当前有效的登录（版本和账号一致、没过期），最近活动的在前 */
  async list(userKey: string, currentId: string | null): Promise<SessionItem[]> {
    const rows = await this.db
      .select({ s: userSessions })
      .from(userSessions)
      .innerJoin(users, and(eq(users.key, userSessions.userKey), eq(users.sessionVersion, userSessions.version)))
      .where(and(eq(userSessions.userKey, userKey), sql`${userSessions.createdAt} > ${new Date(this.now() - SESSION_DAYS * 86400_000)}`))
      .orderBy(desc(userSessions.lastSeenAt));
    return rows.map(({ s }) => ({
      id: s.id,
      device: deviceLabel(s.userAgent),
      ip: s.ip,
      createdAt: s.createdAt.toISOString(),
      lastSeenAt: s.lastSeenAt.toISOString(),
      current: s.id === currentId,
    }));
  }

  /** 每个账号登录中的设备数（后台用户列表用） */
  async counts(): Promise<Map<string, number>> {
    const rows = await this.db
      .select({ key: userSessions.userKey, n: sql<number>`count(*)::int` })
      .from(userSessions)
      .innerJoin(users, and(eq(users.key, userSessions.userKey), eq(users.sessionVersion, userSessions.version)))
      .where(sql`${userSessions.createdAt} > ${new Date(this.now() - SESSION_DAYS * 86400_000)}`)
      .groupBy(userSessions.userKey);
    return new Map(rows.map((r) => [r.key, r.n]));
  }

  /** 退出某一台设备；不是自己的会话时返回 false */
  async revoke(userKey: string, id: string): Promise<boolean> {
    const rows = await this.db
      .delete(userSessions)
      .where(and(eq(userSessions.id, id), eq(userSessions.userKey, userKey)))
      .returning({ id: userSessions.id });
    this.cache.set(id, null);
    return rows.length > 0;
  }

  /** 删掉这个账号除 keepId 以外的所有登录记录 */
  async revokeOthers(userKey: string, keepId: string | null) {
    const rows = await this.db
      .delete(userSessions)
      .where(keepId ? and(eq(userSessions.userKey, userKey), ne(userSessions.id, keepId)) : eq(userSessions.userKey, userKey))
      .returning({ id: userSessions.id });
    for (const r of rows) this.cache.set(r.id, null);
  }

  /** 改了 sessionVersion 后，把当前会话的版本跟上（其余的随旧版本一起失效） */
  async rebind(id: string, version: number) {
    await this.db.update(userSessions).set({ version }).where(eq(userSessions.id, id));
    const c = this.cache.get(id);
    if (c) c.version = version;
  }

  /** 删掉过期和版本落后的记录 */
  async cleanup(): Promise<number> {
    const expired = await this.db
      .delete(userSessions)
      .where(lt(userSessions.createdAt, new Date(this.now() - SESSION_DAYS * 86400_000)))
      .returning({ id: userSessions.id });
    const stale = await this.db
      .delete(userSessions)
      .where(sql`${userSessions.version} < (select ${users.sessionVersion} from ${users} where ${users.key} = ${userSessions.userKey}) or not exists (select 1 from ${users} where ${users.key} = ${userSessions.userKey})`)
      .returning({ id: userSessions.id });
    for (const r of [...expired, ...stale]) this.cache.delete(r.id);
    return expired.length + stale.length;
  }
}
