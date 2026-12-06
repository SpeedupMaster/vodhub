import type { AdminTask } from '@vodhub/shared';
import { eq } from 'drizzle-orm';
import type { Collector, Logger } from '../collector/collector.ts';
import type { Db } from '../db/client.ts';
import { sources } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import type { FollowService } from '../follow/service.ts';
import type { HealthService } from '../health/service.ts';
import type { NotifyService } from '../notify/service.ts';

export interface TaskDef {
  name: string;
  label: string;
  intervalMin: number;
  /** 启动后第一次运行的延迟 */
  firstDelayMs: number;
  /** 返回一句结果摘要；接收关闭信号以便优雅中止 */
  run: (signal?: AbortSignal) => Promise<string>;
}

interface TaskState {
  def: TaskDef;
  running: Promise<void> | null;
  lastRunAt: Date | null;
  lastResult: string | null;
  lastError: string | null;
  nextRunAt: Date | null;
  timers: NodeJS.Timeout[];
  /** 连续失败次数 */
  fails: number;
}

/** 任务第一次失败 / 失败后恢复时的回调（系统告警用） */
export type TaskOutcomeListener = (e: {
  name: string;
  label: string;
  kind: 'failed' | 'recovered';
  error: string | null;
  fails: number;
}) => void | Promise<void>;

export class TaskBusyError extends AppError {
  constructor(message: string) {
    super(message, 409);
  }
}

/**
 * 进程内的定时任务：采集、健康检测、清理。
 * 个人站单进程部署，用不着 Redis 队列；同名任务不会并发执行，可以在后台手动触发。
 */
export class TaskRunner {
  private readonly tasks = new Map<string, TaskState>();
  private started = false;
  private stopController: AbortController | null = null;
  private listeners: TaskOutcomeListener[] = [];

  constructor(private readonly log?: Logger) {}

  register(def: TaskDef) {
    this.tasks.set(def.name, {
      def,
      running: null,
      lastRunAt: null,
      lastResult: null,
      lastError: null,
      nextRunAt: null,
      timers: [],
      fails: 0,
    });
  }

  onOutcome(fn: TaskOutcomeListener) {
    this.listeners.push(fn);
  }

  private emit(t: TaskState, kind: 'failed' | 'recovered') {
    for (const fn of this.listeners) {
      void Promise.resolve(
        fn({ name: t.def.name, label: t.def.label, kind, error: t.lastError, fails: t.fails }),
      ).catch((err) => this.log?.warn({ err }, '任务告警回调失败'));
    }
  }

  get isStarted() {
    return this.started;
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.stopController = new AbortController();
    for (const t of this.tasks.values()) {
      const every = t.def.intervalMin * 60_000;
      t.nextRunAt = new Date(Date.now() + t.def.firstDelayMs);
      const first = setTimeout(() => {
        void this.tick(t);
        const timer = setInterval(() => void this.tick(t), every);
        timer.unref?.();
        t.timers.push(timer);
      }, t.def.firstDelayMs);
      first.unref?.();
      t.timers.push(first);
    }
    this.log?.info({ tasks: [...this.tasks.keys()] }, '定时任务已启动');
  }

  /** 停止调度、向运行中任务发出中止信号，并在 timeoutMs 内等待在途任务优雅结束 */
  async stop(timeoutMs = 15_000): Promise<void> {
    this.started = false;
    for (const t of this.tasks.values()) {
      for (const timer of t.timers) clearTimeout(timer);
      t.timers = [];
      t.nextRunAt = null;
    }
    const ctrl = this.stopController;
    this.stopController = null;
    ctrl?.abort(new Error('服务正在关闭'));

    const inFlight = [...this.tasks.values()].map((t) => t.running).filter((p): p is Promise<void> => p !== null);
    if (inFlight.length === 0) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const wait = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve();
      }, timeoutMs);
      timer.unref?.();
    });
    try {
      await Promise.race([Promise.allSettled(inFlight), wait]);
      if (timedOut) {
        const still = [...this.tasks.values()].filter((t) => t.running).map((t) => t.def.name);
        if (still.length) this.log?.warn({ tasks: still, timeoutMs }, '部分后台任务在关闭超时内未结束');
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private async tick(t: TaskState) {
    if (this.started) t.nextRunAt = new Date(Date.now() + t.def.intervalMin * 60_000);
    if (t.running) return; // 上一轮还没跑完
    await this.execute(t);
  }

  private execute(t: TaskState): Promise<void> {
    if (!this.stopController) this.stopController = new AbortController();
    const signal = this.stopController.signal;
    t.running = (async () => {
      t.lastRunAt = new Date();
      try {
        t.lastResult = await t.def.run(signal);
        t.lastError = null;
        if (t.fails > 0) {
          t.fails = 0;
          this.emit(t, 'recovered');
        }
      } catch (err) {
        if (signal.aborted) {
          this.log?.info({ task: t.def.name }, '定时任务因服务关闭已中止');
          return;
        }
        t.lastError = err instanceof Error ? err.message : String(err);
        t.fails++;
        this.log?.warn({ err, task: t.def.name }, '定时任务失败');
        if (t.fails === 1) this.emit(t, 'failed');
      } finally {
        t.running = null;
      }
    })();
    return t.running;
  }

  /** 立即运行；返回的 Promise 在任务结束时完成 */
  runNow(name: string): Promise<void> {
    const t = this.tasks.get(name);
    if (!t) throw new Error(`没有这个任务：${name}`);
    if (t.running) throw new TaskBusyError(`${t.def.label}正在运行`);
    return this.execute(t);
  }

  has(name: string) {
    return this.tasks.has(name);
  }

  get(name: string): AdminTask | null {
    const t = this.tasks.get(name);
    return t ? this.view(t) : null;
  }

  list(): AdminTask[] {
    return [...this.tasks.values()].map((t) => this.view(t));
  }

  private view(t: TaskState): AdminTask {
    return {
      name: t.def.name,
      label: t.def.label,
      intervalMin: t.def.intervalMin,
      running: !!t.running,
      lastRunAt: t.lastRunAt?.toISOString() ?? null,
      lastResult: t.lastResult,
      lastError: t.lastError,
      nextRunAt: t.nextRunAt?.toISOString() ?? null,
    };
  }
}

/** 最多 limit 个并发地处理列表；收到 signal 中止后不再拉取新项 */
async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>, signal?: AbortSignal) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length && !signal?.aborted) await fn(items[i++]!);
  });
  await Promise.all(workers);
}

export interface DefaultTaskDeps {
  db: Db;
  collector: Collector;
  health: HealthService;
  log?: Logger;
  collectIntervalMin: number;
  /** 增量采集后执行（追剧比对、待合并扫描） */
  afterCollect?: (signal?: AbortSignal) => Promise<unknown>;
  /** 每日清理时顺带执行（图片缓存、过期会话），返回一句摘要 */
  extraCleanup?: () => Promise<string>;
}

/** 注册默认任务：增量采集、接口层检测（5 分钟）、播放层检测（30 分钟）、清理（每天） */
export function registerDefaultTasks(runner: TaskRunner, d: DefaultTaskDeps) {
  const enabled = () =>
    d.db.select({ id: sources.id, name: sources.name }).from(sources).where(eq(sources.enabled, true));
  // 回溯时长比间隔多 1 小时，避免资源站时间偏差漏采
  const hours = Math.ceil(d.collectIntervalMin / 60) + 1;

  runner.register({
    name: 'collect',
    label: '增量采集',
    intervalMin: d.collectIntervalMin,
    firstDelayMs: 30_000,
    async run(signal) {
      let done = 0;
      let failed = 0;
      let skipped = 0;
      for (const s of await enabled()) {
        if (signal?.aborted) break;
        // 熔断冷却中的源暂停采集；半开时这次采集就是探测
        if (d.collector.isRunning(s.id) || !(await d.health.allowed(s.id))) {
          skipped++;
          continue;
        }
        try {
          await d.collector.run(s.id, 'incremental', { hours, signal });
          done++;
        } catch (err) {
          if (signal?.aborted) break;
          failed++;
          d.log?.warn({ err, source: s.name }, '定时增量采集失败');
        }
      }
      if (!signal?.aborted && d.afterCollect)
        await d.afterCollect(signal).catch((err) => d.log?.warn({ err }, '采集后的追剧比对失败'));
      return `采集 ${done} 个源${failed ? `，失败 ${failed}` : ''}${skipped ? `，跳过 ${skipped}（采集中或熔断）` : ''}`;
    },
  });

  runner.register({
    name: 'health-api',
    label: '接口层检测',
    intervalMin: 5,
    firstDelayMs: 60_000,
    async run(signal) {
      const list = await enabled();
      let checked = 0;
      let failed = 0;
      let skipped = 0;
      await pool(
        list,
        4,
        async (s) => {
          // 熔断冷却中不打扰；冷却结束（半开）时这次检测就是探测
          if (!(await d.health.allowed(s.id))) {
            skipped++;
            return;
          }
          try {
            const c = await d.health.checkApi(s.id);
            checked++;
            if (!c.ok) failed++;
          } catch {
            skipped++;
          }
        },
        signal,
      );
      return `检测 ${checked} 个源${failed ? `，失败 ${failed}` : '，全部正常'}${skipped ? `，跳过 ${skipped}` : ''}`;
    },
  });

  runner.register({
    name: 'health-play',
    label: '播放层检测',
    intervalMin: 30,
    firstDelayMs: 3 * 60_000,
    async run(signal) {
      const list = await enabled();
      const health = await d.health.all();
      let ok = 0;
      let total = 0;
      let skipped = 0;
      // 每个源抽 3 集，单源内串行，源之间 2 个并发，避免占满带宽
      await pool(
        list,
        2,
        async (s) => {
          if (health.get(s.id)?.breaker && health.get(s.id)!.breaker !== 'closed') {
            skipped++;
            return;
          }
          try {
            const rows = await d.health.checkPlay(s.id);
            total += rows.length;
            ok += rows.filter((r) => r.ok).length;
          } catch {
            skipped++;
          }
        },
        signal,
      );
      return `抽检 ${total} 集，成功 ${ok}${skipped ? `，跳过 ${skipped} 个源` : ''}`;
    },
  });

  runner.register({
    name: 'cleanup',
    label: '清理检测记录',
    intervalMin: 24 * 60,
    firstDelayMs: 10 * 60_000,
    async run() {
      await d.health.cleanup(7);
      const extra = d.extraCleanup ? await d.extraCleanup() : '';
      return `已删除 7 天前的检测记录和播放上报${extra ? `；${extra}` : ''}`;
    },
  });
}

export interface FollowTaskDeps {
  follow: FollowService;
  notify: NotifyService;
}

/** 追剧任务：每 10 分钟专项采集被追的剧并比对更新；每分钟把到时间的推送（免打扰结束 / 每日汇总）推出去 */
export function registerFollowTasks(runner: TaskRunner, d: FollowTaskDeps) {
  runner.register({
    name: 'follow',
    label: '追剧更新',
    intervalMin: 10,
    firstDelayMs: 2 * 60_000,
    async run() {
      const fetched = await d.follow.refresh();
      const r = await d.follow.check();
      await d.notify.cleanup();
      const sent = [
        r.episodes && `新集 ${r.episodes}`,
        r.finished && `完结 ${r.finished}`,
        r.online && `上线 ${r.online}`,
      ].filter(Boolean);
      return `${fetched}；${sent.length ? `提醒：${sent.join('、')}` : '没有新提醒'}${r.deferred ? `，${r.deferred} 条等待可播放` : ''}`;
    },
  });

  runner.register({
    name: 'push',
    label: '推送队列',
    intervalMin: 1,
    firstDelayMs: 20_000,
    async run() {
      const n = await d.notify.flush();
      return n ? `推送 ${n} 条` : '没有待推送的消息';
    },
  });
}
