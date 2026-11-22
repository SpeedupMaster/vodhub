import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';

export type Db = PgDatabase<PgQueryResultHKT>;

export interface DbHandle {
  db: Db;
  kind: 'pglite' | 'postgres';
  migrate(): Promise<void>;
  close(): Promise<void>;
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
  };
}
