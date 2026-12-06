import type { TmdbService } from '../meta/tmdb.ts';
import type { NotifyService } from '../notify/service.ts';
import type { BackupService } from '../services/backups.ts';
import type { MergeService } from '../services/merges.ts';
import type { OffsiteService } from '../services/offsite.ts';
import type { TaskRunner } from './runner.ts';

export interface PolishTaskDeps {
  tmdb: TmdbService;
  merges: MergeService;
  /** 没有配置备份时为 null（不注册备份任务） */
  backups: BackupService | null;
  /** 异地备份（只在有本地备份时注册） */
  offsite?: OffsiteService | null;
}

/** M5 的后台任务：TMDB 补全（30 分钟）、待合并扫描（每小时）、每日备份（每小时检查是否到点） */
export function registerPolishTasks(runner: TaskRunner, d: PolishTaskDeps) {
  runner.register({
    name: 'tmdb',
    label: 'TMDB 元数据',
    intervalMin: 30,
    firstDelayMs: 5 * 60_000,
    async run() {
      if (!(await d.tmdb.configured())) return '未配置 TMDB 密钥，跳过';
      return d.tmdb.run();
    },
  });

  runner.register({
    name: 'merge-scan',
    label: '重复影片扫描',
    intervalMin: 60,
    firstDelayMs: 4 * 60_000,
    async run() {
      const r = await d.merges.scan({ autoMerge: true });
      const parts: string[] = [];
      if (r.cleaned) parts.push(`清理失效 ${r.cleaned} 条`);
      if (r.scanned) parts.push(`检查 ${r.scanned} 部新影片，新增 ${r.found} 条`);
      if (r.autoMerged) parts.push(`自动合并 ${r.autoMerged} 条安全项`);
      return parts.length ? parts.join('，') : '没有新影片或可自动合并项';
    },
  });

  const backups = d.backups;
  if (backups) {
    runner.register({
      name: 'backup',
      label: '每日备份',
      intervalMin: 60,
      firstDelayMs: 6 * 60_000,
      async run() {
        if (!(await backups.due())) return `今天已备份或未到 ${backups.opts.hour} 点`;
        const f = await backups.run();
        return `已备份 ${f.name}（${(f.size / 1024 / 1024).toFixed(1)} MB）`;
      },
    });
  }

  const offsite = d.offsite;
  if (backups && offsite) {
    // 每 30 分钟看一次：有新的本地备份还没传就传；失败会抛错，触发系统告警
    runner.register({
      name: 'offsite',
      label: '异地备份',
      intervalMin: 30,
      firstDelayMs: 8 * 60_000,
      async run() {
        if (!(await offsite.enabled())) return '未配置异地备份，跳过';
        return offsite.upload();
      },
    });
  }
}

/** 后台任务第一次失败、以及失败后恢复时，通知打开了“系统告警”的用户 */
export function wireTaskAlerts(runner: TaskRunner, notify: NotifyService) {
  runner.onOutcome(async (e) => {
    const users = await notify.usersWith('systemAlert');
    for (const userKey of users) {
      await notify.notify(
        e.kind === 'failed'
          ? {
              userKey,
              kind: 'system',
              title: `后台任务失败：${e.label}`,
              body: (e.error ?? '未知错误').slice(0, 200),
              href: '/admin',
            }
          : { userKey, kind: 'system', title: `后台任务恢复：${e.label}`, body: '最近一次运行成功', href: '/admin' },
      );
    }
  });
}
