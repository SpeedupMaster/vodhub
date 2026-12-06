import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type DbHandle, openDb } from '../src/db/client.ts';

const dirs: string[] = [];
const handles: DbHandle[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (handles.length) {
    await handles
      .pop()!
      .close()
      .catch(() => {});
  }
  while (dirs.length) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

describe('PGlite 数据目录独占锁与启动校验', () => {
  it('同一 pglite 目录禁止并发打开，关闭后可重新打开', async () => {
    const dir = makeTempDir('vodhub-pglite-lock-');
    const h1 = await openDb(`pglite:${dir}`);
    handles.push(h1);

    // 第二个打开者应立即被独占锁拦截，而不是并发写入导致 WAL 损坏
    await expect(openDb(`pglite:${dir}`)).rejects.toThrow(/已被.*占用|PID/i);

    // 释放后再次打开应正常就绪
    handles.pop();
    await h1.close();

    const h2 = await openDb(`pglite:${dir}`);
    handles.push(h2);
    expect(h2.kind).toBe('pglite');
  }, 20_000);

  it('损坏的 pglite 目录在 openDb 阶段即报错并释放锁，而不是拖到 migrate', async () => {
    const dir = makeTempDir('vodhub-pglite-corrupt-');
    const h1 = await openDb(`pglite:${dir}`);
    await h1.close();

    // 破坏 pg_control 模拟 WAL/控制文件损坏
    writeFileSync(join(dir, 'global', 'pg_control'), Buffer.alloc(8192, 0xff));

    await expect(openDb(`pglite:${dir}`)).rejects.toThrow(/PGlite.*启动失败|损坏/);

    // 失败后锁必须已释放，不会误报“已被占用”
    await expect(openDb(`pglite:${dir}`)).rejects.toThrow(/PGlite.*启动失败|损坏/);
  }, 20_000);
});
