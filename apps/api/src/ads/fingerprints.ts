import { adSegmentKey, type AdFingerprintItem, type AdFingerprintList, type AdReport, type FingerprintStatus, type MediaPlaylist } from '@vodhub/shared';
import { and, desc, eq, ilike, inArray, lt, lte, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { adFingerprints, adFingerprintVideos } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import type { SettingsService } from '../services/settings.ts';

const ACTIVE_TTL_MS = 60_000;
/** 每次最多记录多少个分片，避免一个异常列表写入大量数据 */
const MAX_KEYS_PER_PLAYLIST = 40;
/** 只记录不超过这个时长的非正片段（广告通常 5–60 秒） */
const MAX_GROUP_SEC = 120;

export class FingerprintError extends AppError {}

const ACTIVE: FingerprintStatus[] = ['auto', 'manual'];

/**
 * 广告指纹库（R6）。
 * 同一条广告会被插进成百上千部剧里，而正片分片只属于一部剧：
 * 每次代理处理 m3u8 时，把“不在正片目录、时长较短”的段里的分片地址记下来，
 * 出现在足够多（默认 5 部）不同影片里的分片自动认定为广告。管理员也可以手动加入或排除。
 */
export class FingerprintService {
  private active: { at: number; keys: Set<string> } | null = null;
  private listeners: (() => void)[] = [];

  constructor(
    private db: Db,
    private settings: SettingsService,
    private now: () => number = Date.now,
  ) {}

  /** 指纹库变化（新认定 / 手动修改）时回调，代理据此清空缓存 */
  onChange(fn: () => void) {
    this.listeners.push(fn);
  }

  private changed() {
    this.active = null;
    for (const fn of this.listeners) fn();
  }

  /** 生效中的指纹（auto + manual） */
  async activeKeys(): Promise<Set<string>> {
    if (this.active && this.now() - this.active.at < ACTIVE_TTL_MS) return this.active.keys;
    const rows = await this.db.select({ key: adFingerprints.key }).from(adFingerprints).where(inArray(adFingerprints.status, ACTIVE));
    this.active = { at: this.now(), keys: new Set(rows.map((r) => r.key)) };
    return this.active.keys;
  }

  /** 从一次去广告分析里挑出候选分片并记录 */
  async record(videoId: number, playlist: MediaPlaylist, report: AdReport) {
    const settings = await this.settings.adFilter();
    if (!settings.fingerprint || report.groups.length < 2) return;
    const picked = new Map<string, { url: string; duration: number }>();
    for (const g of report.groups) {
      const candidate = g.removed.length > 0 || (!g.isMainDir && g.durationSec <= MAX_GROUP_SEC);
      if (!candidate) continue;
      for (let i = g.start; i < g.start + g.count && picked.size < MAX_KEYS_PER_PLAYLIST; i++) {
        const s = playlist.segments[i]!;
        const key = adSegmentKey(s.uri);
        if (!picked.has(key)) picked.set(key, { url: s.uri, duration: s.duration });
      }
    }
    if (picked.size === 0) return;

    const at = new Date(this.now());
    const keys = [...picked.keys()];
    await this.db
      .insert(adFingerprints)
      .values(keys.map((key) => ({ key, sampleUrl: picked.get(key)!.url, durationSec: picked.get(key)!.duration, seenCount: 1, firstSeenAt: at, lastSeenAt: at })))
      .onConflictDoUpdate({ target: adFingerprints.key, set: { seenCount: sql`${adFingerprints.seenCount} + 1`, lastSeenAt: at } });
    const added = await this.db
      .insert(adFingerprintVideos)
      .values(keys.map((key) => ({ key, videoId })))
      .onConflictDoNothing()
      .returning({ key: adFingerprintVideos.key });
    if (added.length === 0) return;
    const addedKeys = added.map((r) => r.key);
    await this.db
      .update(adFingerprints)
      .set({ videoCount: sql`${adFingerprints.videoCount} + 1` })
      .where(inArray(adFingerprints.key, addedKeys));
    const promoted = await this.db
      .update(adFingerprints)
      .set({ status: 'auto' })
      .where(
        and(inArray(adFingerprints.key, addedKeys), eq(adFingerprints.status, 'candidate'), sql`${adFingerprints.videoCount} >= ${settings.fingerprintMinVideos}`),
      )
      .returning({ key: adFingerprints.key });
    if (promoted.length) this.changed();
  }

  /** 修改“出现在几部影片”阈值后重新判断：达标的候选认定为广告，不再达标的自动认定退回候选（手动设置不变） */
  async reapplyThreshold() {
    const { fingerprintMinVideos: n } = await this.settings.adFilter();
    const up = await this.db
      .update(adFingerprints)
      .set({ status: 'auto' })
      .where(and(eq(adFingerprints.status, 'candidate'), sql`${adFingerprints.videoCount} >= ${n}`))
      .returning({ key: adFingerprints.key });
    const down = await this.db
      .update(adFingerprints)
      .set({ status: 'candidate' })
      .where(and(eq(adFingerprints.status, 'auto'), sql`${adFingerprints.videoCount} < ${n}`))
      .returning({ key: adFingerprints.key });
    if (up.length || down.length) this.changed();
  }

  async list(opts: { status?: FingerprintStatus | 'active'; q?: string; page: number; pageSize: number }): Promise<AdFingerprintList> {
    const conds: SQL[] = [];
    if (opts.status === 'active') conds.push(inArray(adFingerprints.status, ACTIVE));
    else if (opts.status) conds.push(eq(adFingerprints.status, opts.status));
    if (opts.q?.trim()) conds.push(ilike(adFingerprints.key, `%${opts.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`));
    const where = conds.length ? and(...conds) : undefined;
    const [rows, [total], counts] = await Promise.all([
      this.db
        .select()
        .from(adFingerprints)
        .where(where)
        .orderBy(desc(adFingerprints.videoCount), desc(adFingerprints.lastSeenAt))
        .limit(opts.pageSize)
        .offset((opts.page - 1) * opts.pageSize),
      this.db.select({ n: sql<number>`count(*)::int` }).from(adFingerprints).where(where),
      this.counts(),
    ]);
    return { items: rows.map(toItem), total: total?.n ?? 0, counts };
  }

  async counts(): Promise<Record<FingerprintStatus, number>> {
    const rows = await this.db
      .select({ status: adFingerprints.status, n: sql<number>`count(*)::int` })
      .from(adFingerprints)
      .groupBy(adFingerprints.status);
    const out: Record<FingerprintStatus, number> = { candidate: 0, auto: 0, manual: 0, ignored: 0 };
    for (const r of rows) out[r.status] = r.n;
    return out;
  }

  /** 手动把一批分片地址加入指纹库（调试器里选中的广告段） */
  async addManual(urls: string[]) {
    const clean = [...new Map(urls.filter((u) => /^https?:\/\//i.test(u)).map((u) => [adSegmentKey(u), u])).entries()];
    if (clean.length === 0) throw new FingerprintError('没有有效的分片地址');
    const at = new Date(this.now());
    await this.db
      .insert(adFingerprints)
      .values(clean.map(([key, url]) => ({ key, sampleUrl: url, status: 'manual' as const, firstSeenAt: at, lastSeenAt: at })))
      .onConflictDoUpdate({ target: adFingerprints.key, set: { status: 'manual' } });
    this.changed();
    return clean.length;
  }

  /** manual：认定为广告；ignored：排除（不是广告）；candidate：恢复自动判断 */
  async setStatus(key: string, status: 'manual' | 'ignored' | 'candidate') {
    const { fingerprintMinVideos } = await this.settings.adFilter();
    const rows = await this.db
      .update(adFingerprints)
      .set({
        status:
          status === 'candidate'
            ? sql`case when ${adFingerprints.videoCount} >= ${fingerprintMinVideos} then 'auto' else 'candidate' end`
            : status,
      })
      .where(eq(adFingerprints.key, key))
      .returning({ key: adFingerprints.key });
    if (rows.length === 0) throw new FingerprintError('指纹不存在');
    this.changed();
  }

  async remove(key: string) {
    await this.db.delete(adFingerprints).where(eq(adFingerprints.key, key));
    this.changed();
  }

  /** 清理：只出现过一部影片、30 天没再见到的候选 */
  async cleanup() {
    const before = new Date(this.now() - 30 * 86400_000);
    const rows = await this.db
      .delete(adFingerprints)
      .where(and(eq(adFingerprints.status, 'candidate'), lte(adFingerprints.videoCount, 1), lt(adFingerprints.lastSeenAt, before)))
      .returning({ key: adFingerprints.key });
    return rows.length;
  }
}

function toItem(r: typeof adFingerprints.$inferSelect): AdFingerprintItem {
  return {
    key: r.key,
    sampleUrl: r.sampleUrl,
    status: r.status,
    videoCount: r.videoCount,
    seenCount: r.seenCount,
    durationSec: r.durationSec,
    firstSeenAt: r.firstSeenAt.toISOString(),
    lastSeenAt: r.lastSeenAt.toISOString(),
  };
}
