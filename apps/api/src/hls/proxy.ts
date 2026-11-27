import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  BUILTIN_AD_RULES,
  filterMediaPlaylist,
  parsePlaylist,
  PlaylistError,
  serializeMaster,
  serializeMedia,
  type AdDebugResult,
  type AdReport,
  type CustomAdRule,
  type MasterPlaylist,
} from '@vodhub/shared';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import type { FingerprintService } from '../ads/fingerprints.ts';
import type { FetchLike } from '../collector/applecms.ts';
import type { Db } from '../db/client.ts';
import { adRuleHits, adRules, episodes, playLines, sources, videoSources } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import { TtlLruCache } from '../lib/lru.ts';
import { safeFetch, SafeFetchError, type LookupFn } from '../net/safe-fetch.ts';
import type { SettingsService } from '../services/settings.ts';

const MAX_PLAYLIST_BYTES = 5 * 1024 * 1024;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 300;
const RULES_TTL_MS = 30 * 1000;

export class ProxyError extends AppError {
  constructor(status: number, message: string) {
    super(message, status);
  }
}

export interface HlsProxyOptions {
  /** 是否允许拉取内网/保留地址（默认由 safeFetch 按环境判定） */
  allowPrivate?: boolean;
  /** 自定义 DNS 解析（测试用） */
  lookup?: LookupFn;
}

export interface ProxiedPlaylist {
  body: string;
  /** 写到 x-vodhub-ads 响应头，播放器据此显示“已去除 N 段广告” */
  adsHeader: string | null;
}

interface EpisodeTarget {
  episodeId: number;
  videoId: number;
  url: string;
  sourceId: number;
  headers: Record<string, string>;
  adFilter: boolean;
}

const b64 = {
  encode: (s: string) => Buffer.from(s).toString('base64url'),
  decode: (s: string) => Buffer.from(s, 'base64url').toString(),
};

const adsHeader = (r: AdReport) => (r.skipped ? 'removed=0; seconds=0; skipped=1' : `removed=${r.removedGroups}; seconds=${r.removedSec}`);

/**
 * m3u8 代理：拉取资源站的 m3u8，去广告、把相对地址改成绝对地址后返回。
 * ts 分片仍由浏览器直连资源站 CDN，服务端只处理文本。
 */
export class HlsProxy {
  private cache = new TtlLruCache<string, ProxiedPlaylist>({ maxSize: CACHE_MAX, ttlMs: CACHE_TTL_MS });
  private rulesCache = new TtlLruCache<number, CustomAdRule[]>({ maxSize: 200, ttlMs: RULES_TTL_MS });

  constructor(
    private db: Db,
    private settings: SettingsService,
    private secret: string,
    private fetchImpl?: FetchLike,
    private fingerprints?: FingerprintService,
    private netOpts: HlsProxyOptions = {},
  ) {
    fingerprints?.onChange(() => this.cache.clear());
  }

  /** R6 的判断函数；指纹库关闭时返回 undefined */
  private async fingerprintTest(enabled: boolean) {
    if (!enabled || !this.fingerprints) return undefined;
    const keys = await this.fingerprints.activeKeys();
    return keys.size ? (k: string) => keys.has(k) : undefined;
  }

  /** 规则变化后清空缓存 */
  invalidate() {
    this.cache.clear();
    this.rulesCache.clear();
  }

  episodeUrl(episodeId: number) {
    return `/api/hls/ep/${episodeId}/index.m3u8`;
  }

  private sign(episodeId: number, url: string) {
    return createHmac('sha256', this.secret).update(`${episodeId}|${url}`).digest('base64url').slice(0, 22);
  }

  private nestedUrl(episodeId: number, url: string) {
    return `/api/hls/sub.m3u8?e=${episodeId}&u=${b64.encode(url)}&s=${this.sign(episodeId, url)}`;
  }

  private async target(episodeId: number): Promise<EpisodeTarget> {
    const [row] = await this.db
      .select({ url: episodes.url, videoId: videoSources.videoId, sourceId: sources.id, headers: sources.headers, adFilter: sources.adFilter })
      .from(episodes)
      .innerJoin(playLines, eq(playLines.id, episodes.lineId))
      .innerJoin(videoSources, eq(videoSources.id, playLines.videoSourceId))
      .innerJoin(sources, eq(sources.id, videoSources.sourceId))
      .where(eq(episodes.id, episodeId));
    if (!row) throw new ProxyError(404, '剧集不存在（可能刚被重新采集，请刷新页面）');
    return { episodeId, ...row };
  }

  async rulesFor(sourceId: number | null): Promise<CustomAdRule[]> {
    const key = sourceId ?? 0;
    const hit = this.rulesCache.get(key);
    if (hit) return hit;
    const rows = await this.db
      .select()
      .from(adRules)
      .where(and(eq(adRules.enabled, true), sourceId ? or(isNull(adRules.sourceId), eq(adRules.sourceId, sourceId)) : isNull(adRules.sourceId)));
    const rules = rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind, pattern: r.pattern, points: r.points }));
    this.rulesCache.set(key, rules);
    return rules;
  }

  private async fetchText(url: string, headers: Record<string, string>): Promise<string> {
    let res: Response;
    try {
      res = await safeFetch(
        url,
        {
          headers: { 'user-agent': 'Mozilla/5.0 (VodHub)', accept: '*/*', ...headers },
          signal: AbortSignal.timeout(10_000),
        },
        {
          fetch: this.fetchImpl,
          allowPrivate: this.netOpts.allowPrivate,
          lookup: this.netOpts.lookup,
          maxRedirects: 5,
        },
      );
    } catch (e) {
      if (e instanceof SafeFetchError) {
        if (e.code === 'INVALID_URL' || e.code === 'PROTOCOL' || e.code === 'PRIVATE_ADDRESS') {
          throw new ProxyError(400, e.message);
        }
        throw new ProxyError(502, e.message);
      }
      throw new ProxyError(502, `无法连接资源站：${(e as Error).message}`);
    }
    if (!res.ok) throw new ProxyError(502, `资源站返回 ${res.status}`);
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > MAX_PLAYLIST_BYTES) throw new ProxyError(502, 'm3u8 文件过大');
    const text = await res.text();
    if (text.length > MAX_PLAYLIST_BYTES) throw new ProxyError(502, 'm3u8 文件过大');
    return text;
  }

  private async recordHits(report: AdReport) {
    if (report.skipped || report.removedGroups === 0) return;
    const counts = new Map<string, number>();
    for (const g of report.groups) {
      if (!g.removed.length) continue;
      for (const h of g.hits) counts.set(h.rule, (counts.get(h.rule) ?? 0) + 1);
    }
    // 每天去掉的广告段数（仪表盘用）
    counts.set(AD_GROUPS_KEY, report.removedGroups);
    const day = new Date().toLocaleDateString('sv-SE');
    for (const [rule, n] of counts) {
      await this.db
        .insert(adRuleHits)
        .values({ day, rule, hits: n })
        .onConflictDoUpdate({ target: [adRuleHits.day, adRuleHits.rule], set: { hits: sql`${adRuleHits.hits} + ${n}` } });
    }
  }

  private async process(t: EpisodeTarget, url: string, noad: boolean): Promise<ProxiedPlaylist> {
    const settings = await this.settings.adFilter();
    const filter = !noad && settings.enabled && t.adFilter;
    const cacheKey = `${t.episodeId}|${url}|${filter ? 1 : 0}`;
    const hit = this.cache.get(cacheKey);
    if (hit) return hit;

    const text = await this.fetchText(url, t.headers);
    let playlist;
    try {
      playlist = parsePlaylist(text, url);
    } catch (e) {
      throw new ProxyError(502, e instanceof PlaylistError ? e.message : '无法解析 m3u8');
    }

    let value: ProxiedPlaylist;
    if (playlist.kind === 'master') {
      value = { body: serializeMaster(playlist, (u) => this.nestedUrl(t.episodeId, u)), adsHeader: null };
    } else if (filter) {
      const { text: body, report } = filterMediaPlaylist(playlist, {
        threshold: settings.threshold,
        maxRemoveRatio: settings.maxRemoveRatio,
        rules: await this.rulesFor(t.sourceId),
        fingerprint: await this.fingerprintTest(settings.fingerprint),
      });
      value = { body, adsHeader: adsHeader(report) };
      void this.recordHits(report).catch(() => {});
      void this.fingerprints?.record(t.videoId, playlist, report).catch(() => {});
    } else {
      value = { body: serializeMedia(playlist), adsHeader: null };
    }

    this.cache.set(cacheKey, value);
    return value;
  }

  async episode(episodeId: number, noad = false) {
    const t = await this.target(episodeId);
    return this.process(t, t.url, noad);
  }

  async nested(episodeId: number, encodedUrl: string, sig: string, noad = false) {
    const url = b64.decode(encodedUrl);
    const expected = Buffer.from(this.sign(episodeId, url));
    const given = Buffer.from(sig);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw new ProxyError(403, '签名无效');
    const t = await this.target(episodeId);
    return this.process(t, url, noad);
  }

  /** 后台调试：分析任意 m3u8 地址（或某一集），返回每一段的得分 */
  async debug(input: { url?: string; episodeId?: number; sourceId?: number | null; threshold?: number }): Promise<AdDebugResult> {
    let url = input.url;
    let headers: Record<string, string> = {};
    let sourceId = input.sourceId ?? null;
    if (input.episodeId) {
      const t = await this.target(input.episodeId);
      url = t.url;
      headers = t.headers;
      sourceId = input.sourceId === undefined ? t.sourceId : sourceId;
    } else if (sourceId) {
      const [s] = await this.db.select({ headers: sources.headers }).from(sources).where(eq(sources.id, sourceId));
      headers = s?.headers ?? {};
    }
    if (!url) throw new ProxyError(400, '请提供 m3u8 地址或剧集 ID');

    let note: string | null = null;
    let playlist;
    try {
      playlist = parsePlaylist(await this.fetchText(url, headers), url);
      if (playlist.kind === 'master') {
        const best = [...(playlist as MasterPlaylist).variants].sort((a, b) => b.bandwidth - a.bandwidth)[0];
        if (!best) throw new ProxyError(502, 'master playlist 中没有子播放列表');
        note = `输入是 master playlist，已选择最高码率的子列表${best.resolution ? `（${best.resolution}）` : ''}`;
        url = best.uri;
        playlist = parsePlaylist(await this.fetchText(url, headers), url);
        if (playlist.kind !== 'media') throw new ProxyError(502, '子播放列表格式不正确');
      }
    } catch (e) {
      if (e instanceof PlaylistError) throw new ProxyError(502, e.message);
      throw e;
    }

    const settings = await this.settings.adFilter();
    const { report } = filterMediaPlaylist(playlist, {
      threshold: input.threshold ?? settings.threshold,
      maxRemoveRatio: settings.maxRemoveRatio,
      rules: await this.rulesFor(sourceId),
      fingerprint: await this.fingerprintTest(settings.fingerprint),
    });
    const removed = new Set(report.skipped ? [] : report.groups.flatMap((g) => g.removed));
    const lines: AdDebugResult['lines'] = playlist.header.map((text) => ({ text, removed: false }));
    playlist.segments.forEach((s, i) => {
      const r = removed.has(i);
      for (const t of s.tags) lines.push({ text: t, removed: r });
      lines.push({ text: `#EXTINF:${s.duration},${s.title}`, removed: r }, { text: s.uri, removed: r });
    });
    lines.push(...playlist.footer.map((text) => ({ text, removed: false })));
    return { mediaUrl: url, note, report, lines };
  }

  /** 近 7 天各规则命中次数 */
  async hits7d(): Promise<Map<string, number>> {
    const since = new Date(Date.now() - 6 * 86400_000).toLocaleDateString('sv-SE');
    const rows = await this.db
      .select({ rule: adRuleHits.rule, n: sql<number>`sum(${adRuleHits.hits})::int` })
      .from(adRuleHits)
      .where(sql`${adRuleHits.day} >= ${since}`)
      .groupBy(adRuleHits.rule);
    return new Map(rows.map((r) => [r.rule, r.n]));
  }
}

export { BUILTIN_AD_RULES };

/** ad_rule_hits 里记录每天去广告段数的特殊键 */
export const AD_GROUPS_KEY = '_groups';
