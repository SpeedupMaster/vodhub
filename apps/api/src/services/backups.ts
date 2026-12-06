import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { BackupFile } from '@vodhub/shared';
import type { Logger } from '../collector/collector.ts';
import type { DbHandle } from '../db/client.ts';
import { AppError } from '../errors.ts';

const NAME_RE = /^vodhub-\d{8}-\d{6}\.(tar\.gz|dump)$/;

export class BackupError extends AppError {}

export type BackupDriver = Pick<DbHandle, 'kind' | 'dumpExt' | 'dump' | 'dumpUnavailable'>;

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * 每日备份：每小时检查一次，到了设定的钟点且今天还没备份就备份一份，只保留最近 keep 份。
 * PGlite 导出整个数据目录（tar.gz，可直接解压成数据目录）；Postgres 用 pg_dump 自定义格式（pg_restore 恢复）。
 */
export class BackupService {
  private running: Promise<BackupFile> | null = null;
  lastError: string | null = null;

  constructor(
    private driver: BackupDriver | null,
    readonly opts: { dir: string; keep: number; hour: number; now?: () => number; log?: Logger },
  ) {}

  private now() {
    return this.opts.now?.() ?? Date.now();
  }

  async unavailable(): Promise<string | null> {
    if (!this.driver) return '当前运行方式不支持备份';
    return this.driver.dumpUnavailable();
  }

  async list(): Promise<BackupFile[]> {
    const names = await readdir(this.opts.dir).catch(() => [] as string[]);
    const out: BackupFile[] = [];
    for (const name of names.filter((n) => NAME_RE.test(n))) {
      const st = await stat(join(this.opts.dir, name)).catch(() => null);
      if (st) out.push({ name, size: st.size, createdAt: st.mtime.toISOString() });
    }
    return out.sort((a, b) => b.name.localeCompare(a.name));
  }

  /** 今天到点了且还没有备份 */
  async due(): Promise<boolean> {
    const now = new Date(this.now());
    if (now.getHours() < this.opts.hour) return false;
    const today = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
    return !(await this.list()).some((f) => f.name.startsWith(`vodhub-${today}-`));
  }

  /** 最近一份备份距今多久（小时）；没有备份时为 null */
  async ageHours(): Promise<number | null> {
    const [latest] = await this.list();
    return latest ? (this.now() - new Date(latest.createdAt).getTime()) / 3600_000 : null;
  }

  run(): Promise<BackupFile> {
    this.running ??= this.doRun().finally(() => (this.running = null));
    return this.running;
  }

  get isRunning() {
    return this.running != null;
  }

  private async doRun(): Promise<BackupFile> {
    const why = await this.unavailable();
    if (why) throw new BackupError(why);
    await mkdir(this.opts.dir, { recursive: true });
    const d = new Date(this.now());
    const name = `vodhub-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}${this.driver!.dumpExt}`;
    const file = join(this.opts.dir, name);
    const tmp = `${file}.partial`;
    try {
      await this.driver!.dump(tmp);
      await rename(tmp, file);
      this.lastError = null;
    } catch (err) {
      await rm(tmp, { force: true });
      this.lastError = (err as Error).message;
      throw new BackupError(`备份失败：${this.lastError}`);
    }
    await this.prune();
    const st = await stat(file);
    this.opts.log?.info({ file: name, size: st.size }, '数据库已备份');
    return { name, size: st.size, createdAt: st.mtime.toISOString() };
  }

  /** 只保留最近 keep 份 */
  async prune() {
    const files = await this.list();
    for (const f of files.slice(this.opts.keep)) await rm(join(this.opts.dir, f.name), { force: true });
  }

  /** 校验文件名后返回完整路径（防目录穿越） */
  path(name: string) {
    if (!NAME_RE.test(name)) throw new BackupError('备份文件名无效');
    return join(this.opts.dir, name);
  }

  async remove(name: string) {
    const file = this.path(name);
    const st = await stat(file).catch(() => null);
    if (!st) throw new BackupError('备份文件不存在');
    await rm(file, { force: true });
  }
}
