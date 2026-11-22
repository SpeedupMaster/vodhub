import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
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

/**
 * 打开数据库：
 *   postgres://…   → Postgres（生产 / Docker）
 *   pglite:<目录>  → 内嵌 PGlite，数据存本地目录（本机开发，无需安装数据库）
 *   memory:        → 内存 PGlite（测试）
 */
export async function openDb(url: string): Promise<DbHandle> {
  if (url === 'memory:' || url.startsWith('pglite:')) {
    const { PGlite } = await import('@electric-sql/pglite');
    const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
    const { drizzle } = await import('drizzle-orm/pglite');
    const dir = url === 'memory:' ? undefined : url.slice('pglite:'.length);
    if (dir) mkdirSync(dir, { recursive: true });
    const options = { extensions: { pg_trgm } };
    const client = dir ? new PGlite(dir, options) : new PGlite(options);
    const db = drizzle({ client }) as unknown as Db;
    return {
      db,
      kind: 'pglite',
      async migrate() {
        const { migrate } = await import('drizzle-orm/pglite/migrator');
        await migrate(db as never, { migrationsFolder: migrationsFolder() });
      },
      close: () => client.close(),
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
  const client = postgres(url, { max: 10, onnotice: () => {} });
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
