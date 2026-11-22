import { eq } from 'drizzle-orm';
import type { Collector, Logger } from '../collector/collector.ts';
import type { Db } from '../db/client.ts';
import { sources } from '../db/schema.ts';

/**
 * M1 的定时增量采集：进程内定时器，依次对所有启用的源做增量采集。
 * M3 引入 Redis + BullMQ 后迁到独立 worker（健康检测、推送也走队列）。
 */
export function startScheduler(db: Db, collector: Collector, log: Logger, intervalMin: number) {
  // 回溯时长比间隔多 1 小时，避免资源站时间偏差漏采
  const hours = Math.ceil(intervalMin / 60) + 1;
  let ticking = false;

  const tick = async () => {
    if (ticking) return;
    ticking = true;
    try {
      const list = await db.select({ id: sources.id, name: sources.name }).from(sources).where(eq(sources.enabled, true));
      for (const s of list) {
        if (collector.isRunning(s.id)) continue;
        try {
          await collector.run(s.id, 'incremental', { hours });
        } catch (err) {
          log.warn({ err, source: s.name }, '定时增量采集失败');
        }
      }
    } finally {
      ticking = false;
    }
  };

  const first = setTimeout(tick, 30_000);
  const timer = setInterval(tick, intervalMin * 60_000);
  log.info({ intervalMin, hours }, '定时增量采集已启动');
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
