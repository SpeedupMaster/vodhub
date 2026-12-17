import type { AdminDashboard } from '@vodhub/shared';
import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { adRuleHits, healthChecks, playReports, videos } from '../db/schema.ts';
import type { HealthService } from '../health/service.ts';
import { AD_GROUPS_KEY } from '../hls/proxy.ts';
import type { TaskRunner } from '../jobs/runner.ts';
import type { AdminService } from './admin.ts';
import type { BackupService } from './backups.ts';
import type { MergeService } from './merges.ts';

const HOUR = 3600_000;
const pad2 = (n: number) => String(n).padStart(2, '0');
const localDay = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const hhmm = (iso: string) => {
  const d = new Date(iso);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

export class DashboardService {
  constructor(
    private readonly db: Db,
    private readonly health: HealthService,
    private readonly admin: AdminService,
    private readonly tasks: TaskRunner,
    private readonly extra: { merges?: MergeService; backups?: BackupService | null } = {},
  ) {}

  async get(): Promise<AdminDashboard> {
    const now = this.health.now();
    const today = new Date(now);
    today.setHours(0, 0, 0, 0);
    const since24h = new Date(now - 24 * HOUR);

    const allSources = await this.admin.listSources();
    const enabled = allSources.filter((s) => s.enabled);

    const day = localDay(today);
    const [[videoCount], [updated], reports, [ads]] = await Promise.all([
      this.db.select({ n: sql<number>`count(*)::int` }).from(videos),
      this.db.select({ n: sql<number>`count(*)::int` }).from(videos).where(gte(videos.updatedAt, today)),
      this.db
        .select({ kind: playReports.kind, n: sql<number>`count(*)::int` })
        .from(playReports)
        .where(gte(playReports.createdAt, since24h))
        .groupBy(playReports.kind),
      this.db
        .select({ n: adRuleHits.hits })
        .from(adRuleHits)
        .where(and(eq(adRuleHits.day, day), eq(adRuleHits.rule, AD_GROUPS_KEY))),
    ]);
    const okN = reports.find((r) => r.kind === 'ok')?.n ?? 0;
    const failN = reports.find((r) => r.kind === 'fail')?.n ?? 0;

    // 近 24 小时可用性：按小时分格（接口层 + 播放层检测）
    const ids = enabled.map((s) => s.id);
    const buckets = ids.length
      ? await this.db
          .select({
            sourceId: healthChecks.sourceId,
            slot: sql<number>`floor(extract(epoch from (${healthChecks.checkedAt} - ${since24h.toISOString()}::timestamptz)) / 3600)::int`,
            ok: sql<number>`count(*) filter (where ${healthChecks.ok})::int`,
            total: sql<number>`count(*)::int`,
          })
          .from(healthChecks)
          .where(
            and(
              inArray(healthChecks.sourceId, ids),
              gte(healthChecks.checkedAt, since24h),
              inArray(healthChecks.layer, ['api', 'play']),
            ),
          )
          .groupBy(healthChecks.sourceId, sql`2`)
      : [];
    const uptime = enabled.map((s) => {
      const mine = buckets.filter((b) => b.sourceId === s.id);
      const cells = Array.from({ length: 24 }, (_, i) => {
        const b = mine.find((x) => x.slot === i);
        if (!b || b.total === 0) return 'none' as const;
        const r = b.ok / b.total;
        return r === 1 ? ('ok' as const) : r >= 0.5 ? ('warn' as const) : ('bad' as const);
      });
      const ok = mine.reduce((a, b) => a + b.ok, 0);
      const total = mine.reduce((a, b) => a + b.total, 0);
      return { sourceId: s.id, name: s.name, pct: total ? Math.round((ok / total) * 1000) / 10 : null, cells };
    });

    const todos: AdminDashboard['todos'] = [];
    for (const s of enabled) {
      const h = s.health;
      const href = `/admin/sources?id=${s.id}`;
      if (h.breaker !== 'closed') {
        todos.push({
          kind: 'breaker',
          text: `${s.name} 熔断中`,
          sub:
            h.breaker === 'half_open'
              ? `连续 ${h.consecutiveFails} 次失败 · 等待半开探测`
              : `连续 ${h.consecutiveFails} 次失败 · ${h.openUntil ? `${hhmm(h.openUntil)} 后半开探测` : ''}`,
          href,
          sourceId: s.id,
        });
      } else if (h.status === 'degraded' || h.status === 'down') {
        todos.push({
          kind: 'degraded',
          text: `${s.name} 健康分 ${h.score}`,
          sub: h.status === 'down' ? '不可用，播放时排在最后' : '降级，播放优先级降低',
          href,
          sourceId: s.id,
        });
      }
      if (h.stale)
        todos.push({ kind: 'stale', text: `${s.name} 已停更`, sub: `超过 48 小时没有新数据`, href, sourceId: s.id });
      // 没绑定的分类就是“不采集”，是有意的设置；只有一个都没绑、这个源什么都采不到时才提醒
      if (s.categoriesTotal > 0 && s.categoriesMapped === 0)
        todos.push({
          kind: 'categories',
          text: `${s.name} 没有绑定任何分类`,
          sub: '这个源什么都不会采集，去绑定分类',
          href,
          sourceId: s.id,
        });
    }

    const pendingMerges = (await this.extra.merges?.pendingCount()) ?? 0;
    if (pendingMerges > 0)
      todos.push({
        kind: 'merge',
        text: `${pendingMerges} 条影片待确认合并`,
        sub: '片名相似但没有自动合并，需要人工确认',
        href: '/admin/videos?tab=merge',
      });
    for (const t of this.tasks.list()) {
      if (t.lastError)
        todos.push({
          kind: 'task',
          text: `${t.label}失败`,
          sub: t.lastError.slice(0, 80),
          href: '/admin',
          task: t.name,
        });
    }
    if (this.extra.backups) {
      const age = await this.extra.backups.ageHours();
      if (age == null || age > 48)
        todos.push({
          kind: 'backup',
          text: age == null ? '还没有数据库备份' : `已经 ${Math.floor(age / 24)} 天没有备份`,
          sub: '在“系统与备份”里可以立即备份',
          href: '/admin/system',
        });
    }

    const groups = ads?.n ?? 0;
    return {
      kpis: {
        videos: videoCount?.n ?? 0,
        updatedToday: updated?.n ?? 0,
        sourcesUsable: enabled.filter((s) => s.health.breaker === 'closed' && s.health.status !== 'down').length,
        sourcesTotal: enabled.length,
        sourcesOpen: enabled.filter((s) => s.health.breaker !== 'closed').length,
        playFailRate24h: okN + failN ? failN / (okN + failN) : null,
        playReports24h: okN + failN,
        adGroupsToday: groups,
      },
      uptime,
      runs: await this.admin.runs(6),
      todos,
      tasks: this.tasks.list(),
      schedulerOn: this.tasks.isStarted,
      pendingMerges,
    };
  }
}
