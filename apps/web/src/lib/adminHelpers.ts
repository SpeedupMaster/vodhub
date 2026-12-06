import type { AdminDashboard, AdRulesOverview, SourceSummary } from '@vodhub/shared';

export type BadgeTone = 'ok' | 'warn' | 'bad';
export interface NavBadge {
  count: number;
  tone: BadgeTone;
}

const SOURCE_TODO_KINDS = new Set(['breaker', 'degraded', 'stale', 'categories']);

/** 7 天命中数合计 */
export function computeAdHits7d(
  builtin: Pick<AdRulesOverview['builtin'][number], 'id' | 'hits7d'>[],
  custom: { hits7d: number }[],
): number {
  const bSum = builtin.reduce((n, r) => n + r.hits7d, 0);
  const cSum = custom.reduce((n, r) => n + r.hits7d, 0);
  return bSum + cSum;
}

/** 计算 AdminTabs 胶囊角标：概览=失败后台任务，采集源=问题源数，影片=待合并数，系统=本地备份提醒 */
export function computeNavBadges(d: AdminDashboard | null): Record<string, NavBadge | null> {
  if (!d) return {};
  const todos = d.todos;
  const failedTasks = todos.filter((t) => t.kind === 'task').length;
  const srcTodos = todos.filter((t) => SOURCE_TODO_KINDS.has(t.kind));
  const srcIds = new Set(srcTodos.map((t) => t.sourceId ?? t.href));
  const srcBad = srcTodos.some((t) => t.kind === 'breaker' || t.kind === 'degraded');
  const backupTodos = todos.filter((t) => t.kind === 'backup').length;
  return {
    overview: failedTasks ? { count: failedTasks, tone: 'bad' } : null,
    sources: srcIds.size ? { count: srcIds.size, tone: srcBad ? 'bad' : 'warn' } : null,
    videos: d.pendingMerges ? { count: d.pendingMerges, tone: 'warn' } : null,
    system: backupTodos ? { count: backupTodos, tone: 'warn' } : null,
  };
}

export function sourceHasIssue(s: SourceSummary): boolean {
  const noCat = s.categoriesTotal > 0 && s.categoriesMapped === 0;
  return (
    s.enabled &&
    (s.health.breaker !== 'closed' ||
      s.health.status === 'degraded' ||
      s.health.status === 'down' ||
      s.health.stale ||
      noCat)
  );
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function formatWatchHours(sec: number): string {
  if (sec < 3600) return `${Math.round(sec / 60)} 分钟`;
  return `${(sec / 3600).toFixed(sec < 36000 ? 1 : 0)} 小时`;
}

export function formatTaskInterval(intervalMin: number): string {
  if (intervalMin >= 1440) return `每 ${intervalMin / 1440} 天`;
  if (intervalMin >= 60) return `每 ${intervalMin / 60} 小时`;
  return `每 ${intervalMin} 分钟`;
}

export function usernameMatchesDeleteConfirm(typed: string, username: string): boolean {
  const clean = typed.trim().toLowerCase();
  return clean.length > 0 && clean === username.trim().toLowerCase();
}

/** 概览页采集源异常判定：24h 可用率 < 100%，或存在熔断/降级待办 */
export function isUptimeSourceIssue(
  u: { sourceId: number; pct: number | null },
  todos: AdminDashboard['todos'],
): boolean {
  if (u.pct != null && u.pct < 100) return true;
  return todos.some((t) => t.sourceId === u.sourceId && (t.kind === 'breaker' || t.kind === 'degraded'));
}
