import type {
  BreakerState,
  HealthCheckRow,
  HealthLayer,
  HealthParts,
  HealthStatus,
  PlayReportInput,
  SourceHealth,
  SourceHealthDetail,
} from '@vodhub/shared';
import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { AppleCmsClient, type FetchLike } from '../collector/applecms.ts';
import type { Collector, Logger } from '../collector/collector.ts';
import type { Db } from '../db/client.ts';
import { episodes, healthChecks, playLines, playReports, sourceHealth, sources, videoSources } from '../db/schema.ts';
import { probeEpisode } from './play-probe.ts';

/** 连续失败多少次熔断 */
export const BREAKER_THRESHOLD = 5;
const BASE_COOLDOWN_MIN = 10;
const MAX_COOLDOWN_MIN = 6 * 60;
const API_TIMEOUT_MS = 8_000;
/** 超过多少小时没有新数据视为停更 */
export const STALE_HOURS = 48;
/** 用户层：同一线路在这个窗口内失败达到 USER_FAIL_LIMIT 次就排到后面 */
export const USER_WINDOW_MIN = 10;
export const USER_FAIL_LIMIT = 3;
const PLAY_SAMPLES = 3;
const HOUR = 3600_000;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
/** 线性映射：x ≤ good 得 1，x ≥ bad 得 0 */
const linear = (x: number, good: number, bad: number) => clamp01((bad - x) / (bad - good));

/** 熔断冷却时长：第 n 次熔断 10 × 2^(n-1) 分钟，最长 6 小时 */
export const cooldownMin = (openCount: number) =>
  Math.min(BASE_COOLDOWN_MIN * 2 ** Math.max(0, openCount - 1), MAX_COOLDOWN_MIN);

export interface ScoreInput {
  checks: { ok: boolean; layer: HealthLayer; latencyMs: number | null; speedKBps: number | null }[];
  latestDataAt: Date | null;
  userOk: number;
  userFail: number;
  now: number;
}

/**
 * 健康分（0–100）= 0.4 可用率 + 0.25 速度 + 0.15 响应时间 + 0.1 新鲜度 + 0.1 (1 − 用户失败率)
 * 没有任何检测数据时返回 null。
 */
export function computeScore(input: ScoreInput): { score: number; parts: HealthParts } | null {
  const checks = input.checks.filter((c) => c.layer !== 'breaker');
  if (checks.length === 0) return null;
  const availability = checks.filter((c) => c.ok).length / checks.length;

  const plays = checks.filter((c) => c.layer === 'play');
  const speeds = plays.filter((c) => c.ok && c.speedKBps != null).map((c) => c.speedKBps!);
  // 没有播放层样本时给中性分；有样本但全失败为 0；2MB/s 及以上满分
  const speed =
    plays.length === 0
      ? 0.6
      : speeds.length === 0
        ? 0
        : clamp01(speeds.reduce((a, b) => a + b, 0) / speeds.length / 2048);

  const apiOk = checks.filter((c) => c.layer === 'api' && c.ok && c.latencyMs != null).map((c) => c.latencyMs!);
  const latency = apiOk.length === 0 ? 0 : linear(apiOk.reduce((a, b) => a + b, 0) / apiOk.length, 300, 5000);

  const freshness = input.latestDataAt ? linear((input.now - input.latestDataAt.getTime()) / HOUR, 24, 72) : 0.5;

  const reports = input.userOk + input.userFail;
  const userFail = reports === 0 ? 0 : input.userFail / reports;

  const parts = { availability, speed, latency, freshness, userFail };
  const score = Math.round(
    100 * (0.4 * availability + 0.25 * speed + 0.15 * latency + 0.1 * freshness + 0.1 * (1 - userFail)),
  );
  return { score, parts };
}

export const statusFor = (score: number | null, breaker: BreakerState): HealthStatus =>
  breaker !== 'closed'
    ? 'down'
    : score == null
      ? 'unknown'
      : score >= 70
        ? 'healthy'
        : score >= 40
          ? 'degraded'
          : 'down';

type HealthRow = typeof sourceHealth.$inferSelect;

export interface BreakerEvent {
  sourceId: number;
  kind: 'open' | 'recovered';
  /** open：这是第几次熔断（1 = 从正常进入熔断）；recovered：恢复前累计的熔断次数 */
  openCount: number;
  cooldownMin: number;
  detail: string;
}

export interface HealthDeps {
  fetch?: FetchLike;
  /** 是否允许播放层探测访问内网/保留地址 */
  allowPrivate?: boolean;
  /** 当前时间（毫秒），测试里用来快进 */
  now?: () => number;
  log?: Logger;
}

const toCheckRow = (r: typeof healthChecks.$inferSelect): HealthCheckRow => ({
  id: r.id,
  layer: r.layer,
  ok: r.ok,
  latencyMs: r.latencyMs,
  speedKBps: r.speedKBps,
  detail: r.detail,
  checkedAt: r.checkedAt.toISOString(),
});

/**
 * 采集源健康检测：接口层 / 播放层 / 用户层三层检测、健康分和熔断器。
 */
export class HealthService {
  private readonly fetchImpl: FetchLike;
  private readonly allowPrivate?: boolean;
  private readonly nowFn: () => number;
  private readonly log?: Logger;
  /** 正在检测的源，避免定时任务和手动探测同时跑 */
  private readonly busy = new Set<string>();
  private readonly breakerListeners: ((e: BreakerEvent) => void | Promise<void>)[] = [];

  /** 订阅熔断状态变化（通知站长用） */
  onBreaker(fn: (e: BreakerEvent) => void | Promise<void>) {
    this.breakerListeners.push(fn);
  }

  private async emitBreaker(e: BreakerEvent) {
    for (const fn of this.breakerListeners) {
      try {
        await fn(e);
      } catch (err) {
        this.log?.warn({ err }, '处理熔断事件失败');
      }
    }
  }

  constructor(
    private readonly db: Db,
    collector: Collector,
    deps: HealthDeps = {},
  ) {
    this.fetchImpl = deps.fetch ?? globalThis.fetch;
    this.allowPrivate = deps.allowPrivate;
    this.nowFn = deps.now ?? Date.now;
    this.log = deps.log;
    // 采集的成败也计入熔断：资源站请求出错算失败，成功说明源可用
    collector.onFinish(async (o) => {
      if (o.ok) await this.recordOutcome(o.sourceId, true);
      else if (o.network) await this.recordOutcome(o.sourceId, false, `采集失败：${o.error ?? ''}`);
    });
  }

  now() {
    return this.nowFn();
  }

  private async row(sourceId: number): Promise<HealthRow> {
    await this.db.insert(sourceHealth).values({ sourceId }).onConflictDoNothing();
    const [r] = await this.db.select().from(sourceHealth).where(eq(sourceHealth.sourceId, sourceId));
    return r!;
  }

  /** 熔断状态：open 且冷却结束时对外显示为 half_open */
  private breakerOf(r: Pick<HealthRow, 'breaker' | 'openUntil'>): BreakerState {
    if (r.breaker === 'open' && r.openUntil && r.openUntil.getTime() <= this.now()) return 'half_open';
    return r.breaker;
  }

  toPublic(r: HealthRow | undefined): SourceHealth {
    if (!r) {
      return {
        status: 'unknown',
        score: null,
        parts: null,
        breaker: 'closed',
        consecutiveFails: 0,
        openCount: 0,
        openUntil: null,
        apiLatencyMs: null,
        latestDataAt: null,
        stale: false,
        lastCheckAt: null,
      };
    }
    const breaker = this.breakerOf(r);
    return {
      status: statusFor(r.score, breaker),
      score: r.score,
      parts: r.parts,
      breaker,
      consecutiveFails: r.consecutiveFails,
      openCount: r.openCount,
      openUntil: r.openUntil?.toISOString() ?? null,
      apiLatencyMs: r.apiLatencyMs,
      latestDataAt: r.latestDataAt?.toISOString() ?? null,
      stale: !!r.latestDataAt && this.now() - r.latestDataAt.getTime() > STALE_HOURS * HOUR,
      lastCheckAt: r.lastCheckAt?.toISOString() ?? null,
    };
  }

  /** 所有源的健康状态（按 sourceId） */
  async all(): Promise<Map<number, SourceHealth>> {
    const rows = await this.db.select().from(sourceHealth);
    return new Map(rows.map((r) => [r.sourceId, this.toPublic(r)]));
  }

  async get(sourceId: number): Promise<SourceHealth> {
    const [r] = await this.db.select().from(sourceHealth).where(eq(sourceHealth.sourceId, sourceId));
    return this.toPublic(r);
  }

  /** 定时采集 / 检测是否可以对这个源发请求：熔断冷却中则跳过 */
  async allowed(sourceId: number): Promise<boolean> {
    const [r] = await this.db.select().from(sourceHealth).where(eq(sourceHealth.sourceId, sourceId));
    return !r || this.breakerOf(r) !== 'open';
  }

  private async addCheck(
    sourceId: number,
    layer: HealthLayer,
    c: { ok: boolean; latencyMs?: number | null; speedKBps?: number | null; detail: string },
  ) {
    const [row] = await this.db
      .insert(healthChecks)
      .values({
        sourceId,
        layer,
        ok: c.ok,
        latencyMs: c.latencyMs ?? null,
        speedKBps: c.speedKBps ?? null,
        detail: c.detail.slice(0, 500),
        checkedAt: new Date(this.now()),
      })
      .returning();
    return toCheckRow(row!);
  }

  // ---------------------------------------------------------------- 熔断器

  /**
   * 记录一次请求结果：
   * - 成功：恢复 closed，清零失败次数和熔断次数
   * - 失败：closed 时连续失败 5 次熔断；open（含半开探测）时再次熔断，冷却时间翻倍
   */
  async recordOutcome(sourceId: number, ok: boolean, why = '') {
    const r = await this.row(sourceId);
    const now = this.now();
    if (ok) {
      if (r.breaker !== 'closed') {
        await this.addCheck(sourceId, 'breaker', { ok: true, detail: '探测成功，熔断已解除' });
        this.log?.info({ sourceId }, '采集源熔断解除');
      }
      const recovered = r.breaker !== 'closed';
      if (r.breaker !== 'closed' || r.consecutiveFails !== 0 || r.openCount !== 0) {
        await this.db
          .update(sourceHealth)
          .set({ breaker: 'closed', consecutiveFails: 0, openCount: 0, openUntil: null, updatedAt: new Date(now) })
          .where(eq(sourceHealth.sourceId, sourceId));
        await this.recompute(sourceId);
      }
      if (recovered)
        await this.emitBreaker({
          sourceId,
          kind: 'recovered',
          openCount: r.openCount,
          cooldownMin: 0,
          detail: '探测成功，熔断已解除',
        });
      return;
    }

    const fails = r.consecutiveFails + 1;
    if (r.breaker === 'open' || fails >= BREAKER_THRESHOLD) {
      const openCount = r.openCount + 1;
      const minutes = cooldownMin(openCount);
      await this.db
        .update(sourceHealth)
        .set({
          breaker: 'open',
          consecutiveFails: fails,
          openCount,
          openUntil: new Date(now + minutes * 60_000),
          updatedAt: new Date(now),
        })
        .where(eq(sourceHealth.sourceId, sourceId));
      const detail =
        r.breaker === 'open'
          ? `半开探测失败，再次熔断（第 ${openCount} 次），冷却 ${minutes} 分钟`
          : `连续 ${fails} 次失败，熔断（第 ${openCount} 次），冷却 ${minutes} 分钟`;
      await this.addCheck(sourceId, 'breaker', { ok: false, detail: why ? `${detail} · ${why}` : detail });
      this.log?.warn({ sourceId, fails, openCount, minutes }, '采集源熔断');
      await this.recompute(sourceId);
      await this.emitBreaker({ sourceId, kind: 'open', openCount, cooldownMin: minutes, detail: why || detail });
    } else {
      await this.db
        .update(sourceHealth)
        .set({ consecutiveFails: fails, updatedAt: new Date(now) })
        .where(eq(sourceHealth.sourceId, sourceId));
    }
  }

  /** 手动恢复：直接关闭熔断器 */
  async reset(sourceId: number) {
    await this.row(sourceId);
    await this.db
      .update(sourceHealth)
      .set({ breaker: 'closed', consecutiveFails: 0, openCount: 0, openUntil: null, updatedAt: new Date(this.now()) })
      .where(eq(sourceHealth.sourceId, sourceId));
    await this.addCheck(sourceId, 'breaker', { ok: true, detail: '管理员手动恢复' });
    await this.recompute(sourceId);
  }

  // ---------------------------------------------------------------- 接口层

  /** 接口层检测：ac=list&pg=1，8 秒超时，不重试（备用地址各试一次） */
  async checkApi(sourceId: number): Promise<HealthCheckRow> {
    const key = `api:${sourceId}`;
    if (this.busy.has(key)) throw new Error('该源正在检测中');
    this.busy.add(key);
    try {
      const [source] = await this.db.select().from(sources).where(eq(sources.id, sourceId));
      if (!source) throw new Error('采集源不存在');
      await this.row(sourceId);
      const client = new AppleCmsClient({
        apiUrl: source.apiUrl,
        backupUrls: source.backupUrls,
        format: source.format,
        headers: source.headers,
        timeoutMs: API_TIMEOUT_MS,
        retries: 0,
        fetch: this.fetchImpl,
        allowPrivate: this.allowPrivate,
      });
      const t0 = performance.now();
      let check: HealthCheckRow;
      let ok = false;
      let why = '';
      try {
        const p = await client.probe();
        const ms = Math.round(performance.now() - t0);
        ok = p.listCount > 0;
        why = ok ? '' : '列表为空';
        const host = p.usedBackup ? ` · 备用地址 ${new URL(p.baseUrl).host}` : '';
        check = await this.addCheck(sourceId, 'api', {
          ok,
          latencyMs: ms,
          detail: `${p.status} ${ms}ms list=${p.listCount}${ok ? '' : '（列表为空）'}${host}`,
        });
        await this.db
          .update(sourceHealth)
          .set({ apiLatencyMs: ok ? ms : null, latestDataAt: p.newest ?? undefined, lastCheckAt: new Date(this.now()) })
          .where(eq(sourceHealth.sourceId, sourceId));
      } catch (err) {
        why = err instanceof Error ? err.message : String(err);
        check = await this.addCheck(sourceId, 'api', { ok: false, detail: why });
        await this.db
          .update(sourceHealth)
          .set({ apiLatencyMs: null, lastCheckAt: new Date(this.now()) })
          .where(eq(sourceHealth.sourceId, sourceId));
      }
      await this.recordOutcome(sourceId, ok, why);
      await this.recompute(sourceId);
      return check;
    } finally {
      this.busy.delete(key);
    }
  }

  // ---------------------------------------------------------------- 播放层

  /** 播放层检测：从这个源最近同步的影片里随机抽 3 集，拉 m3u8 并测第一个分片的下载速度 */
  async checkPlay(sourceId: number, samples = PLAY_SAMPLES): Promise<HealthCheckRow[]> {
    const key = `play:${sourceId}`;
    if (this.busy.has(key)) throw new Error('该源正在检测中');
    this.busy.add(key);
    try {
      const [source] = await this.db.select().from(sources).where(eq(sources.id, sourceId));
      if (!source) throw new Error('采集源不存在');
      await this.row(sourceId);
      const pool = await this.db
        .select({ id: episodes.id, url: episodes.url })
        .from(episodes)
        .innerJoin(playLines, eq(playLines.id, episodes.lineId))
        .innerJoin(videoSources, eq(videoSources.id, playLines.videoSourceId))
        .where(eq(videoSources.sourceId, sourceId))
        .orderBy(desc(videoSources.syncedAt), desc(episodes.sort))
        .limit(60);
      if (pool.length === 0) return [];
      const picked = [...pool].sort(() => Math.random() - 0.5).slice(0, samples);
      const rows: HealthCheckRow[] = [];
      const probeOpts = this.allowPrivate != null ? { allowPrivate: this.allowPrivate } : {};
      for (const ep of picked) {
        const r = await probeEpisode(this.fetchImpl, ep.url, source.headers, probeOpts);
        rows.push(await this.addCheck(sourceId, 'play', { ...r, detail: `ep#${ep.id} ${r.detail}` }));
      }
      await this.db
        .update(sourceHealth)
        .set({ lastCheckAt: new Date(this.now()) })
        .where(eq(sourceHealth.sourceId, sourceId));
      await this.recompute(sourceId);
      return rows;
    } finally {
      this.busy.delete(key);
    }
  }

  // ---------------------------------------------------------------- 用户层

  /** 播放器上报；线路不存在（例如刚被重新采集替换）时忽略 */
  async report(userKey: string, input: PlayReportInput): Promise<boolean> {
    const [line] = await this.db
      .select({ sourceId: videoSources.sourceId })
      .from(playLines)
      .innerJoin(videoSources, eq(videoSources.id, playLines.videoSourceId))
      .where(eq(playLines.id, input.lineId));
    if (!line) return false;
    await this.db.insert(playReports).values({
      sourceId: line.sourceId,
      lineId: input.lineId,
      episodeId: input.episodeId ?? null,
      userKey,
      kind: input.kind,
      reason: input.reason?.slice(0, 200) ?? null,
      createdAt: new Date(this.now()),
    });
    if (input.kind === 'fail') await this.recompute(line.sourceId);
    return true;
  }

  /** 最近 10 分钟内失败次数达到上限的线路 */
  async demotedLines(lineIds: number[]): Promise<Set<number>> {
    if (lineIds.length === 0) return new Set();
    const rows = await this.db
      .select({ lineId: playReports.lineId, n: sql<number>`count(*)::int` })
      .from(playReports)
      .where(
        and(
          inArray(playReports.lineId, lineIds),
          eq(playReports.kind, 'fail'),
          gte(playReports.createdAt, new Date(this.now() - USER_WINDOW_MIN * 60_000)),
        ),
      )
      .groupBy(playReports.lineId);
    return new Set(rows.filter((r) => r.n >= USER_FAIL_LIMIT).map((r) => r.lineId));
  }

  // ---------------------------------------------------------------- 健康分

  async recompute(sourceId: number) {
    const now = this.now();
    const since = new Date(now - 24 * HOUR);
    const [r] = await this.db.select().from(sourceHealth).where(eq(sourceHealth.sourceId, sourceId));
    if (!r) return;
    const checks = await this.db
      .select({
        ok: healthChecks.ok,
        layer: healthChecks.layer,
        latencyMs: healthChecks.latencyMs,
        speedKBps: healthChecks.speedKBps,
      })
      .from(healthChecks)
      .where(and(eq(healthChecks.sourceId, sourceId), gte(healthChecks.checkedAt, since)));
    const reports = await this.db
      .select({ kind: playReports.kind, n: sql<number>`count(*)::int` })
      .from(playReports)
      .where(and(eq(playReports.sourceId, sourceId), gte(playReports.createdAt, since)))
      .groupBy(playReports.kind);
    const count = (k: string) => reports.find((x) => x.kind === k)?.n ?? 0;
    const result = computeScore({
      checks,
      latestDataAt: r.latestDataAt,
      userOk: count('ok'),
      userFail: count('fail'),
      now,
    });
    await this.db
      .update(sourceHealth)
      .set({
        score: result?.score ?? null,
        parts: result?.parts ?? null,
        status: statusFor(result?.score ?? null, r.breaker),
        updatedAt: new Date(now),
      })
      .where(eq(sourceHealth.sourceId, sourceId));
  }

  // ---------------------------------------------------------------- 后台展示

  async detail(sourceId: number): Promise<SourceHealthDetail> {
    const now = this.now();
    const health = await this.get(sourceId);
    const log = (
      await this.db
        .select()
        .from(healthChecks)
        .where(eq(healthChecks.sourceId, sourceId))
        .orderBy(desc(healthChecks.checkedAt), desc(healthChecks.id))
        .limit(40)
    ).map(toCheckRow);
    const api = log.find((c) => c.layer === 'api') ?? null;
    // 最近一轮播放层检测（同一轮的样本时间相近）
    const plays = log.filter((c) => c.layer === 'play');
    const lastPlayAt = plays[0] ? new Date(plays[0].checkedAt).getTime() : 0;
    const round = plays.filter((c) => lastPlayAt - new Date(c.checkedAt).getTime() < 5 * 60_000);
    const speeds = round.filter((c) => c.ok && c.speedKBps != null).map((c) => c.speedKBps!);

    const reportCount = async (kind: 'ok' | 'fail', sinceMs: number) => {
      const [x] = await this.db
        .select({ n: sql<number>`count(*)::int` })
        .from(playReports)
        .where(
          and(
            eq(playReports.sourceId, sourceId),
            eq(playReports.kind, kind),
            gte(playReports.createdAt, new Date(now - sinceMs)),
          ),
        );
      return x?.n ?? 0;
    };
    const [demoted] = await this.db.select({ n: sql<number>`count(*)::int` }).from(
      this.db
        .select({ lineId: playReports.lineId })
        .from(playReports)
        .where(
          and(
            eq(playReports.sourceId, sourceId),
            eq(playReports.kind, 'fail'),
            gte(playReports.createdAt, new Date(now - USER_WINDOW_MIN * 60_000)),
          ),
        )
        .groupBy(playReports.lineId)
        .having(sql`count(*) >= ${USER_FAIL_LIMIT}`)
        .as('d'),
    );

    return {
      health,
      layers: {
        api,
        play: {
          ok: round.filter((c) => c.ok).length,
          total: round.length,
          avgSpeedKBps: speeds.length ? Math.round(speeds.reduce((a, b) => a + b, 0) / speeds.length) : null,
          at: plays[0]?.checkedAt ?? null,
          detail: round.find((c) => !c.ok)?.detail ?? round[0]?.detail ?? null,
        },
        user: {
          fails10m: await reportCount('fail', USER_WINDOW_MIN * 60_000),
          fails24h: await reportCount('fail', 24 * HOUR),
          oks24h: await reportCount('ok', 24 * HOUR),
          demotedLines: demoted?.n ?? 0,
        },
      },
      log,
    };
  }

  /** 清理旧记录 */
  async cleanup(days = 7) {
    const before = new Date(this.now() - days * 24 * HOUR);
    await this.db.delete(healthChecks).where(lt(healthChecks.checkedAt, before));
    await this.db.delete(playReports).where(lt(playReports.createdAt, before));
  }
}
