import type { AdminDashboard, AdminTask, SourceSummary } from '@vodhub/shared';
import { describe, expect, it } from 'vitest';
import {
  computeAdHits7d,
  computeNavBadges,
  formatBytes,
  formatTaskInterval,
  formatWatchHours,
  isUptimeSourceIssue,
  sourceHasIssue,
  usernameMatchesDeleteConfirm,
  visibleAdminTasks,
  visibleAdminTodos,
  visibleBuiltinAdRules,
} from '../src/lib/adminHelpers.ts';

function makeTask(overrides: Partial<AdminTask> = {}): AdminTask {
  return {
    name: 'collect',
    label: '增量采集',
    intervalMin: 30,
    running: false,
    lastRunAt: null,
    nextRunAt: null,
    lastResult: null,
    lastError: null,
    ...overrides,
  };
}

describe('adminHelpers', () => {
  it('filters out offsite tasks and offsite task todos', () => {
    const tasks = [makeTask({ name: 'collect' }), makeTask({ name: 'offsite', label: '异地备份' }), makeTask({ name: 'backup', label: '数据库备份' })];
    expect(visibleAdminTasks(tasks).map((t) => t.name)).toEqual(['collect', 'backup']);

    const todos: AdminDashboard['todos'] = [
      { kind: 'task', text: '异地备份失败', sub: 'err', href: '/admin', task: 'offsite' },
      { kind: 'task', text: '增量采集失败', sub: 'err', href: '/admin', task: 'collect' },
      { kind: 'backup', text: '还没有数据库备份', sub: '本地备份', href: '/admin/system' },
    ];
    expect(visibleAdminTodos(todos)).toHaveLength(2);
    expect(visibleAdminTodos(todos).some((t) => t.task === 'offsite')).toBe(false);
  });

  it('computes navBadges with overview holding failed tasks and system holding local backups only', () => {
    const dash = {
      pendingMerges: 3,
      todos: [
        { kind: 'task', text: '异地备份失败', sub: '', href: '/admin', task: 'offsite' },
        { kind: 'task', text: '增量采集失败', sub: '', href: '/admin', task: 'collect' },
        { kind: 'breaker', text: '卧龙熔断', sub: '', href: '/admin/sources?id=2', sourceId: 2 },
        { kind: 'stale', text: '卧龙停更', sub: '', href: '/admin/sources?id=2', sourceId: 2 },
        { kind: 'backup', text: '无本地备份', sub: '', href: '/admin/system' },
      ],
    } as unknown as AdminDashboard;

    const badges = computeNavBadges(dash);
    expect(badges.overview).toEqual({ count: 1, tone: 'bad' });
    expect(badges.sources).toEqual({ count: 1, tone: 'bad' });
    expect(badges.videos).toEqual({ count: 3, tone: 'warn' });
    expect(badges.system).toEqual({ count: 1, tone: 'warn' });
    expect(computeNavBadges(null)).toEqual({});
  });

  it('filters R6 from builtin ad rules and excludes R6 from 7-day hit totals', () => {
    const builtin = [
      { id: 'R1', name: '路径不同', points: 40, desc: '', hits7d: 10 },
      { id: 'R6', name: '指纹库命中', points: 100, desc: '', hits7d: 99 },
    ];
    const custom = [{ hits7d: 5 }];
    expect(visibleBuiltinAdRules(builtin).map((r) => r.id)).toEqual(['R1']);
    expect(computeAdHits7d(builtin, custom)).toBe(15);
  });

  it('formats bytes, watch hours, and task intervals accurately', () => {
    expect(formatBytes(512)).toBe('1 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatBytes(2.5 * 1024 ** 3)).toBe('2.50 GB');

    expect(formatWatchHours(1800)).toBe('30 分钟');
    expect(formatWatchHours(5400)).toBe('1.5 小时');
    expect(formatWatchHours(43200)).toBe('12 小时');

    expect(formatTaskInterval(20)).toBe('每 20 分钟');
    expect(formatTaskInterval(120)).toBe('每 2 小时');
    expect(formatTaskInterval(1440)).toBe('每 1 天');
  });

  it('checks delete username confirmation case-insensitively with trim', () => {
    expect(usernameMatchesDeleteConfirm(' Alice ', 'alice')).toBe(true);
    expect(usernameMatchesDeleteConfirm('bob', 'alice')).toBe(false);
    expect(usernameMatchesDeleteConfirm('', 'alice')).toBe(false);
  });

  it('detects source issues only for enabled sources', () => {
    const base = {
      enabled: true,
      categoriesTotal: 10,
      categoriesMapped: 8,
      health: { breaker: 'closed', status: 'healthy', stale: false },
    } as unknown as SourceSummary;
    expect(sourceHasIssue(base)).toBe(false);
    expect(sourceHasIssue({ ...base, health: { ...base.health, breaker: 'open' } })).toBe(true);
    expect(sourceHasIssue({ ...base, categoriesMapped: 0 })).toBe(true);
    expect(sourceHasIssue({ ...base, enabled: false, health: { ...base.health, breaker: 'open' } })).toBe(false);
  });

  it('flags degraded or breaker uptime sources even when 24h pct is 100 or null', () => {
    const todos: AdminDashboard['todos'] = [
      { kind: 'degraded', text: '延迟降级', sub: '', href: '/admin/sources?id=2', sourceId: 2 },
      { kind: 'breaker', text: '熔断', sub: '', href: '/admin/sources?id=3', sourceId: 3 },
    ];
    expect(isUptimeSourceIssue({ sourceId: 1, pct: 100 }, todos)).toBe(false);
    expect(isUptimeSourceIssue({ sourceId: 1, pct: 95 }, todos)).toBe(true);
    expect(isUptimeSourceIssue({ sourceId: 2, pct: 100 }, todos)).toBe(true);
    expect(isUptimeSourceIssue({ sourceId: 3, pct: null }, todos)).toBe(true);
  });
});
