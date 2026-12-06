import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { sources } from '../db/schema.ts';
import type { HealthService } from '../health/service.ts';
import type { NotifyService } from './service.ts';

/**
 * 线路异常提醒：采集源从正常进入熔断、以及熔断解除时，通知打开了“线路异常提醒”的用户。
 * 半开探测失败后的再次熔断不重复提醒。
 */
export function wireBreakerAlerts(db: Db, health: HealthService, notify: NotifyService) {
  health.onBreaker(async (e) => {
    if (e.kind === 'open' && e.openCount !== 1) return;
    const users = await notify.usersWith('lineAlert');
    if (users.length === 0) return;
    const [s] = await db.select({ name: sources.name }).from(sources).where(eq(sources.id, e.sourceId));
    const name = s?.name ?? `#${e.sourceId}`;
    for (const userKey of users) {
      await notify.notify(
        e.kind === 'open'
          ? {
              userKey,
              kind: 'line',
              title: `线路异常：${name} 已熔断`,
              body: `暂停 ${e.cooldownMin} 分钟后自动探测；播放时会优先用其他源。${e.detail ? `原因：${e.detail.slice(0, 120)}` : ''}`,
              href: '/admin/sources',
            }
          : {
              userKey,
              kind: 'line',
              title: `线路恢复：${name}`,
              body: '探测成功，已恢复采集和播放排序',
              href: '/admin/sources',
            },
      );
    }
  });
}
