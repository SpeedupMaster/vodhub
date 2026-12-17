import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createConnection, createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';

export type Db = PgDatabase<PgQueryResultHKT>;

export interface DbHandle {
  db: Db;
  kind: 'pglite' | 'postgres';
  migrate(): Promise<void>;
  close(): Promise<void>;
  /** 备份文件扩展名 */
  dumpExt: '.tar.gz' | '.dump';
  /** 把整个数据库导出到文件（PGlite：数据目录 tar.gz；Postgres：pg_dump -Fc） */
  dump(file: string): Promise<void>;
  /** 能否备份；不能时返回原因 */
  dumpUnavailable(): Promise<string | null>;
}

/** 运行命令，失败时带上 stderr */
function run(cmd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((ok, fail) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-2000)));
    p.on('error', fail);
    p.on('close', (code) => (code === 0 ? ok() : fail(new Error(err.trim() || `${cmd} 退出码 ${code}`))));
  });
}

/** 开发时迁移文件在 apps/api/drizzle，打包后在 dist 旁边的 drizzle */
function migrationsFolder(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [resolve(here, '../drizzle'), resolve(here, '../../drizzle'), resolve(process.cwd(), 'drizzle')];
  const found = candidates.find((d) => existsSync(resolve(d, 'meta/_journal.json')));
  if (!found) throw new Error(`找不到数据库迁移目录，已尝试：${candidates.join(', ')}`);
  return found;
}

/** 探测当前占锁进程的 PID；若 socket 已失效（僵尸文件）返回 null */
function probeLockHolder(lockPath: string): Promise<{ alive: boolean; pid: string | null }> {
  return new Promise((done) => {
    const sock = createConnection(lockPath);
    let data = '';
    let settled = false;
    const finish = (res: { alive: boolean; pid: string | null }) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      done(res);
    };
    sock.setTimeout(500, () => finish({ alive: true, pid: null }));
    sock.on('data', (chunk) => {
      data += chunk.toString('utf8');
    });
    sock.on('end', () => finish({ alive: true, pid: data.trim() || null }));
    sock.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ECONNREFUSED' || err.code === 'ENOENT') finish({ alive: false, pid: null });
      else finish({ alive: true, pid: null });
    });
  });
}

function listenLockServer(lockPath: string): Promise<Server> {
  return new Promise((ok, fail) => {
    const server = createServer((socket) => {
      socket.end(String(process.pid));
    });
    server.unref();
    server.once('error', fail);
    server.listen(lockPath, () => {
      server.removeListener('error', fail);
      ok(server);
    });
  });
}

/**
 * 为 PGlite 数据目录加跨进程独占锁（Windows Named Pipe / POSIX Unix Socket）：
 * - 进程强杀/崩溃时由内核自动回收（Windows）或通过探活识别僵尸文件（POSIX）
 * - 独立于监听端口，彻底阻止不同端口、启动竞态或关停窗口并发打开同一目录写坏 WAL
 */
async function acquirePgliteDirLock(dir: string): Promise<{ canonical: string; release: () => Promise<void> }> {
  mkdirSync(dir, { recursive: true });
  const canonical = realpathSync.native(dir);
  const key = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 24);
  const isWin = process.platform === 'win32';
  const lockPath = isWin ? `\\\\.\\pipe\\vodhub-pglite-${hash}` : join(tmpdir(), `vodhub-pglite-${hash}.sock`);

  let server: Server;
  try {
    server = await listenLockServer(lockPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    const probe = await probeLockHolder(lockPath);
    if (!probe.alive) {
      if (!isWin) rmSync(lockPath, { force: true });
      else await new Promise((r) => setTimeout(r, 50));
      try {
        server = await listenLockServer(lockPath);
      } catch (retryErr) {
        if ((retryErr as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw retryErr;
        throw new Error(`PGlite 数据目录 ${canonical} 已被另一个进程占用，禁止并发打开以防损坏 WAL`);
      }
    } else {
      const who = probe.pid ? `（PID ${probe.pid}）` : '';
      throw new Error(`PGlite 数据目录 ${canonical} 已被另一个进程${who}占用，禁止并发打开以防损坏 WAL`);
    }
  }

  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    await new Promise<void>((done) => server.close(() => done()));
    if (!isWin) rmSync(lockPath, { force: true });
  };
  return { canonical, release };
}

/**
 * 打开数据库：
 *   postgres://…   → Postgres（生产 / Docker）
 *   pglite:<目录>  → 内嵌 PGlite，数据存本地目录（本机开发，无需安装数据库）
 *   memory:        → 内存 PGlite（测试）
 */
export async function openDb(url: string): Promise<DbHandle> {
  if (url === 'memory:' || url.startsWith('pglite:')) {
    let PGlite: typeof import('@electric-sql/pglite').PGlite;
    let pg_trgm: typeof import('@electric-sql/pglite/contrib/pg_trgm').pg_trgm;
    try {
      ({ PGlite } = await import('@electric-sql/pglite'));
      ({ pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm'));
    } catch (err) {
      throw new Error('当前运行环境未内置 PGlite，请通过环境变量 DATABASE_URL 配置外部 PostgreSQL 连接串', {
        cause: err,
      });
    }
    const { drizzle } = await import('drizzle-orm/pglite');
    const dir = url === 'memory:' ? undefined : url.slice('pglite:'.length);
    const lock = dir ? await acquirePgliteDirLock(dir) : null;
    const options = { extensions: { pg_trgm } };
    const client = dir ? new PGlite(dir, options) : new PGlite(options);
    try {
      await client.waitReady;
    } catch (err) {
      await lock?.release();
      const target = lock?.canonical ?? 'memory:';
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(
        `PGlite 数据目录 ${target} 启动失败（可能因 WAL/控制文件损坏；请先备份该目录，再从 data/backups 恢复最近的 .tar.gz 备份）：${detail}`,
        { cause: err },
      );
    }
    const db = drizzle({ client }) as unknown as Db;
    return {
      db,
      kind: 'pglite',
      async migrate() {
        const { migrate } = await import('drizzle-orm/pglite/migrator');
        await migrate(db as never, { migrationsFolder: migrationsFolder() });
      },
      async close() {
        try {
          await client.close();
        } finally {
          await lock?.release();
        }
      },
      dumpExt: '.tar.gz',
      async dump(file) {
        const blob = await client.dumpDataDir('gzip');
        await writeFile(file, Buffer.from(await blob.arrayBuffer()));
      },
      dumpUnavailable: async () => null,
    };
  }

  const postgres = (await import('postgres')).default;
  const { drizzle } = await import('drizzle-orm/postgres-js');
  const client = postgres(url, { max: 5, idle_timeout: 60, onnotice: () => {} });
  const db = drizzle({ client }) as unknown as Db;
  return {
    db,
    kind: 'postgres',
    async migrate() {
      const { migrate } = await import('drizzle-orm/postgres-js/migrator');
      await migrate(db as never, { migrationsFolder: migrationsFolder() });
    },
    close: () => client.end(),
    dumpExt: '.dump',
    // 连接串通过环境变量传给 pg_dump，避免出现在进程列表里
    dump: (file) => run('pg_dump', ['-Fc', '--no-owner', '-f', file], pgEnv(url)),
    async dumpUnavailable() {
      try {
        await run('pg_dump', ['--version']);
        return null;
      } catch {
        return '找不到 pg_dump：请安装 PostgreSQL 客户端（Docker 镜像已自带）';
      }
    },
  };
}

/** postgres:// 连接串 → libpq 环境变量 */
function pgEnv(url: string): NodeJS.ProcessEnv {
  const u = new URL(url);
  const env: NodeJS.ProcessEnv = {
    PGHOST: decodeURIComponent(u.hostname),
    PGPORT: u.port || '5432',
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, '')),
  };
  const ssl = u.searchParams.get('sslmode');
  if (ssl) env.PGSSLMODE = ssl;
  return env;
}
