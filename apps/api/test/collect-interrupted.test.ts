import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Collector, type Logger } from '../src/collector/collector.ts';
import { type DbHandle, openDb } from '../src/db/client.ts';
import { collectRuns, sources } from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';

const quiet: Logger = { info() {}, warn() {}, error() {} };
let handle: DbHandle;

beforeAll(async () => {
  handle = await openDb('memory:');
  await handle.migrate();
  await seed(handle.db);
});
afterAll(() => handle.close());

describe('启动时收尾上次没跑完的采集', () => {
  it('“进行中”的记录标成中断，已结束的不动', async () => {
    const [src] = await handle.db
      .insert(sources)
      .values({ name: '源甲', apiUrl: 'http://a.invalid/api' })
      .returning({ id: sources.id });
    const [running] = await handle.db
      .insert(collectRuns)
      .values({ sourceId: src!.id, mode: 'full', pages: 204 })
      .returning();
    const doneAt = new Date('2026-01-01T00:00:00Z');
    const [done] = await handle.db
      .insert(collectRuns)
      .values({ sourceId: src!.id, mode: 'incremental', status: 'ok', finishedAt: doneAt })
      .returning();

    const n = await new Collector(handle.db, quiet).markInterrupted();
    expect(n).toBe(1);

    const [r] = await handle.db.select().from(collectRuns).where(eq(collectRuns.id, running!.id));
    expect(r!.status).toBe('error');
    expect(r!.error).toBe('服务重启，采集中断');
    expect(r!.finishedAt).not.toBeNull();
    expect(r!.pages).toBe(204); // 已经采到的进度保留

    const [d] = await handle.db.select().from(collectRuns).where(eq(collectRuns.id, done!.id));
    expect(d!.status).toBe('ok');
    expect(d!.finishedAt).toEqual(doneAt);

    expect(await new Collector(handle.db, quiet).markInterrupted()).toBe(0);
  });
});
