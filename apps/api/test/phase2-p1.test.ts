import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeTitle } from '@vodhub/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { Collector, type Logger, titlePinyin } from '../src/collector/collector.ts';
import { chunk } from '../src/db/batch.ts';
import { type DbHandle, openDb } from '../src/db/client.ts';
import { categories, mergeCandidates, sources, videoSources, videos, watchDays } from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';
import { FollowService } from '../src/follow/service.ts';
import { HealthService } from '../src/health/service.ts';
import { HlsProxy } from '../src/hls/proxy.ts';
import { TaskRunner } from '../src/jobs/runner.ts';
import { ImageService } from '../src/meta/images.ts';
import { TmdbService } from '../src/meta/tmdb.ts';
import { Sealer } from '../src/notify/secrets.ts';
import { NotifyService } from '../src/notify/service.ts';
import { AdminService } from '../src/services/admin.ts';
import { CatalogService } from '../src/services/catalog.ts';
import { MergeService } from '../src/services/merges.ts';
import { SettingsService } from '../src/services/settings.ts';
import { StatsService } from '../src/services/stats.ts';
import { base32Decode, hotp, stepAt } from '../src/services/totp.ts';
import { VideosAdminService } from '../src/services/videos-admin.ts';

const quiet: Logger = { info() {}, warn() {}, error() {} };

function sealV1Legacy(secret: string, value: unknown): string {
  const key = createHash('sha256').update(`vodhub-seal:${secret}`).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join(
    '.',
  );
}

describe('Phase 2 P1：索引、批处理、事务并发、优雅停机、密钥重加密与缓存', () => {
  let handle: DbHandle;
  let tvId: number;

  beforeAll(async () => {
    handle = await openDb('memory:');
    await handle.migrate();
    await seed(handle.db);
    const [tv] = await handle.db.select({ id: categories.id }).from(categories).where(eq(categories.slug, 'tv'));
    tvId = tv!.id;
  });

  afterAll(async () => {
    await handle?.close();
  });

  it('chunk() 正确处理空数组与各类边界大小', () => {
    expect(chunk([])).toEqual([]);
    expect(chunk([1, 2, 3], 5)).toEqual([[1, 2, 3]]);
    expect(chunk([1, 2, 3, 4], 2)).toEqual([
      [1, 2],
      [3, 4],
    ]);
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('0014 迁移创建了 Phase 2 全部性能索引', async () => {
    const res = (await handle.db.execute(sql`
      select indexname, indexdef
      from pg_indexes
      where schemaname = 'public'
    `)) as { rows: { indexname: string; indexdef: string }[] };
    const defs = new Map(res.rows.map((r) => [r.indexname, r.indexdef]));

    expect(defs.get('videos_title_trgm_idx')).toContain('gin_trgm_ops');
    expect(defs.get('videos_title_initials_pattern_idx')).toContain('text_pattern_ops');
    expect(defs.get('videos_area_trgm_idx')).toContain('gin_trgm_ops');
    expect(defs.get('videos_tmdb_cast_trgm_idx')).toContain('gin_trgm_ops');
    expect(defs.has('watch_days_video_user_idx')).toBe(true);
  });

  it('AdminService.deleteSource 事务删除源与孤立影片，同时保留多源影片', async () => {
    const collector = new Collector(handle.db, quiet);
    const health = new HealthService(handle.db, collector);
    const admin = new AdminService(handle.db, collector, health);

    const [s1] = await handle.db
      .insert(sources)
      .values({ name: '待删源1', apiUrl: 'https://del1.test/api.php' })
      .returning();
    const [s2] = await handle.db
      .insert(sources)
      .values({ name: '保留源2', apiUrl: 'https://del2.test/api.php' })
      .returning();

    const [vOnly] = await handle.db
      .insert(videos)
      .values({ title: '独有片', titleNorm: '独有片', categoryId: tvId })
      .returning();
    const [vShared] = await handle.db
      .insert(videos)
      .values({ title: '共有片', titleNorm: '共有片', categoryId: tvId })
      .returning();
    await handle.db.insert(videoSources).values([
      { videoId: vOnly!.id, sourceId: s1!.id, remoteVodId: 'd1', remoteTitle: '独有片' },
      { videoId: vShared!.id, sourceId: s1!.id, remoteVodId: 'd2', remoteTitle: '共有片' },
      { videoId: vShared!.id, sourceId: s2!.id, remoteVodId: 'd3', remoteTitle: '共有片' },
    ]);

    await admin.deleteSource(s1!.id);

    expect(await handle.db.select().from(videos).where(eq(videos.id, vOnly!.id))).toHaveLength(0);
    expect(await handle.db.select().from(videos).where(eq(videos.id, vShared!.id))).toHaveLength(1);
  });

  it('MergeService.resolve 原子防并发重复合并，且并发 scan 串行执行不冲突', async () => {
    const settings = new SettingsService(handle.db);
    const videosAdmin = new VideosAdminService(handle.db);
    const merges = new MergeService(handle.db, settings, videosAdmin);

    const [sA] = await handle.db
      .insert(sources)
      .values({ name: '合并源A', apiUrl: 'https://ma.test/api.php' })
      .returning();
    const [sB] = await handle.db
      .insert(sources)
      .values({ name: '合并源B', apiUrl: 'https://mb.test/api.php' })
      .returning();

    const add = async (title: string, sourceId: number) => {
      const [v] = await handle.db
        .insert(videos)
        .values({
          title,
          titleNorm: normalizeTitle(title),
          titlePinyin: titlePinyin(title).full,
          year: 2026,
          categoryId: tvId,
          actors: '张伟,李明',
        })
        .returning();
      await handle.db
        .insert(videoSources)
        .values({ videoId: v!.id, sourceId, remoteVodId: `mr-${v!.id}`, remoteTitle: title });
      return v!;
    };

    const a = await add('并发扫描剧', sA!.id);
    const b = await add('并发扫描剧一', sB!.id);

    // 并发触发两次 scan：串行化执行且只生成 1 条待确认记录
    const [r1, r2] = await Promise.all([merges.scan(), merges.scan()]);
    expect(r1.found + r2.found).toBeGreaterThanOrEqual(1);
    const rows = await handle.db.select().from(mergeCandidates).where(eq(mergeCandidates.videoId, b.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.targetId).toBe(a.id);

    // 并发触发两次 resolve：只允许 1 次成功，其余报错
    const settled = await Promise.allSettled([
      merges.resolve(rows[0]!.id, 'merge', 'target', 'smart'),
      merges.resolve(rows[0]!.id, 'merge', 'target', 'smart'),
    ]);
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
    expect(settled.filter((s) => s.status === 'rejected')).toHaveLength(1);
    expect(await handle.db.select().from(videos).where(eq(videos.id, b.id))).toHaveLength(0);
    expect(await handle.db.select().from(videos).where(eq(videos.id, a.id))).toHaveLength(1);
  });

  it('TaskRunner.stop() 发出中止信号并等待在途任务结束，且不触发误报失败告警', async () => {
    const runner = new TaskRunner(quiet);
    const outcomes: string[] = [];
    runner.onOutcome((e) => {
      outcomes.push(`${e.name}:${e.kind}`);
    });

    let aborted = false;
    let finished = false;
    runner.register({
      name: 'slow-abortable',
      label: '可中止任务',
      intervalMin: 60,
      firstDelayMs: 60_000,
      async run(signal) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 10_000);
          signal?.addEventListener(
            'abort',
            () => {
              aborted = true;
              clearTimeout(timer);
              reject(signal.reason ?? new Error('aborted'));
            },
            { once: true },
          );
        });
        finished = true;
        return 'done';
      },
    });

    runner.start();
    const runPromise = runner.runNow('slow-abortable');
    await new Promise((r) => setTimeout(r, 20));
    await runner.stop(2_000);
    await runPromise;

    expect(aborted).toBe(true);
    expect(finished).toBe(false);
    expect(outcomes).toEqual([]);
    expect(runner.get('slow-abortable')?.running).toBe(false);
  });

  it('Sealer 支持历史默认 purpose 回退且跨子系统隔离；app.resealSecrets() 将旧密文升级到新密钥与独立 purpose', async () => {
    const oldKey = 'phase2-old-key-0123456789abcdef';
    const newKey = 'phase2-new-key-fedcba9876543210';

    // 1. 验证 Sealer 语义：notify 与 2fa 互相隔离，但都能兼容旧默认 'seal' purpose 并标记 needsReseal
    const legacySeal = new Sealer(oldKey, null, 'seal');
    const notifyCur = new Sealer(newKey, oldKey, 'notify');
    const tfaCur = new Sealer(newKey, oldKey, '2fa');

    const legacyV2 = legacySeal.seal({ secret: 'from-legacy-purpose' });
    const legacyV1 = sealV1Legacy(oldKey, { secret: 'from-v1' });
    const notifyOnly = notifyCur.seal({ token: 'notify-only' });

    expect(notifyCur.open(legacyV2)).toEqual({ secret: 'from-legacy-purpose' });
    expect(notifyCur.needsReseal(legacyV2)).toBe(true);
    expect(notifyCur.open(legacyV1)).toEqual({ secret: 'from-v1' });
    expect(notifyCur.needsReseal(legacyV1)).toBe(true);
    expect(tfaCur.open(notifyOnly)).toBeNull();

    // 2. 端到端验证 app.resealSecrets()：升级后移除 oldSecretKey 仍可正常解密 TMDB / 推送渠道 / 2FA
    const h = await openDb('memory:');
    await h.migrate();
    await seed(h.db);
    let t = Date.UTC(2026, 11, 5, 10, 0, 0);
    const mockTmdbFetch = async () => Response.json({ images: {}, results: [] });
    const mockNotifyFetch = async () => Response.json({ code: 200 });

    try {
      const oldApp = await buildApp({
        db: h.db,
        sitePassword: 'owner-pass-1',
        cookieSecret: 'c'.repeat(32),
        cookieSecure: false,
        secretKey: oldKey,
        tmdbFetch: mockTmdbFetch,
        notifyFetch: mockNotifyFetch,
        now: () => t,
      });
      let barkId = 0;
      let tfaSecret = '';
      try {
        const login = await oldApp.inject({
          method: 'POST',
          url: '/api/auth/login',
          payload: { password: 'owner-pass-1' },
        });
        const cookie = login.cookies.find((c) => c.name === 'vh_session')!.value;
        expect(
          (
            await oldApp.inject({
              method: 'PUT',
              url: '/api/admin/tmdb',
              cookies: { vh_session: cookie },
              payload: { key: 'tmdb-key-1' },
            })
          ).statusCode,
        ).toBe(200);
        const ch = await oldApp.inject({
          method: 'POST',
          url: '/api/push/channels',
          cookies: { vh_session: cookie },
          payload: { kind: 'bark', url: 'https://api.day.app/bark-key-1', name: '测试Bark' },
        });
        expect(ch.statusCode).toBe(201);
        barkId = ch.json<{ id: number }>().id;

        const setup = await oldApp.inject({
          method: 'POST',
          url: '/api/account/2fa/setup',
          cookies: { vh_session: cookie },
          payload: { password: 'owner-pass-1' },
        });
        tfaSecret = setup.json<{ secret: string }>().secret;
        expect(
          (
            await oldApp.inject({
              method: 'POST',
              url: '/api/account/2fa/enable',
              cookies: { vh_session: cookie },
              payload: { code: hotp(base32Decode(tfaSecret), stepAt(t)) },
            })
          ).statusCode,
        ).toBe(200);
      } finally {
        await oldApp.close();
      }

      // 启动新密钥 + oldSecretKey 并执行 resealSecrets()
      const rotatedApp = await buildApp({
        db: h.db,
        sitePassword: 'owner-pass-1',
        cookieSecret: 'c'.repeat(32),
        cookieSecure: false,
        secretKey: newKey,
        oldSecretKey: oldKey,
        tmdbFetch: mockTmdbFetch,
        notifyFetch: mockNotifyFetch,
        now: () => t,
      });
      try {
        const resealed = await rotatedApp.resealSecrets();
        expect(resealed).toBeGreaterThanOrEqual(3); // TMDB + Bark + 2FA
        expect(await rotatedApp.resealSecrets()).toBe(0); // 幂等
      } finally {
        await rotatedApp.close();
      }

      // 去掉 oldSecretKey 重启：TMDB、Bark 推送、2FA 登录全部正常工作
      const newOnlyApp = await buildApp({
        db: h.db,
        sitePassword: 'owner-pass-1',
        cookieSecret: 'c'.repeat(32),
        cookieSecure: false,
        secretKey: newKey,
        tmdbFetch: mockTmdbFetch,
        notifyFetch: mockNotifyFetch,
        now: () => t,
      });
      try {
        t += 30_000;
        const step1 = await newOnlyApp.inject({
          method: 'POST',
          url: '/api/auth/login',
          payload: { password: 'owner-pass-1' },
        });
        expect(step1.json()).toEqual({ ok: true, twoFactor: true });
        const pending = step1.cookies.find((c) => c.name === 'vh_2fa')!.value;
        const step2 = await newOnlyApp.inject({
          method: 'POST',
          url: '/api/auth/login/2fa',
          cookies: { vh_2fa: pending },
          payload: { code: hotp(base32Decode(tfaSecret), stepAt(t)) },
        });
        expect(step2.statusCode).toBe(200);
        const cookie = step2.cookies.find((c) => c.name === 'vh_session')!.value;
        const testPush = await newOnlyApp.inject({
          method: 'POST',
          url: `/api/push/channels/${barkId}/test`,
          cookies: { vh_session: cookie },
        });
        expect(testPush.json<{ ok: boolean }>().ok).toBe(true);
        const sys = await newOnlyApp.inject({
          method: 'GET',
          url: '/api/admin/system',
          cookies: { vh_session: cookie },
        });
        expect(sys.json<{ tmdb: { configured: boolean } }>().tmdb.configured).toBe(true);
      } finally {
        await newOnlyApp.close();
      }
    } finally {
      await h.close();
    }
  });

  it('CatalogService.saveHistory 并发上报不会导致 watch_days 观看时长重复累加', async () => {
    let t = Date.UTC(2026, 11, 6, 12, 0, 0);
    const settings = new SettingsService(handle.db);
    const collector = new Collector(handle.db, quiet);
    const health = new HealthService(handle.db, collector);
    const notify = new NotifyService(handle.db, settings, { secretKey: 's'.repeat(32) });
    const follow = new FollowService(handle.db, collector, health, notify);
    const proxy = new HlsProxy(handle.db, settings, 's'.repeat(32));
    const stats = new StatsService(
      handle.db,
      async () => 'Asia/Shanghai',
      () => t,
    );
    const catalog = new CatalogService(
      handle.db,
      settings,
      proxy,
      health,
      follow,
      { timezone: async () => 'Asia/Shanghai', hiddenCategories: async () => [] },
      stats,
    );

    const [v] = await handle.db
      .insert(videos)
      .values({ title: '并发历史剧', titleNorm: '并发历史剧', categoryId: tvId })
      .returning();

    // 先写入初始进度 100s
    await catalog.saveHistory('u_hist', {
      videoId: v!.id,
      epKey: 'n1',
      epLabel: '第1集',
      lineId: null,
      positionSec: 100,
      durationSec: 2400,
    });
    t += 15_000;
    // 15 秒后两个并发请求同时上报 115s（例如定时上报 + pagehide beacon）
    await Promise.all([
      catalog.saveHistory('u_hist', {
        videoId: v!.id,
        epKey: 'n1',
        epLabel: '第1集',
        lineId: null,
        positionSec: 115,
        durationSec: 2400,
      }),
      catalog.saveHistory('u_hist', {
        videoId: v!.id,
        epKey: 'n1',
        epLabel: '第1集',
        lineId: null,
        positionSec: 115,
        durationSec: 2400,
      }),
    ]);

    const rows = await handle.db.select().from(watchDays).where(eq(watchDays.userKey, 'u_hist'));
    expect(rows).toHaveLength(1);
    // 初始 20s (FRESH_CAP_SEC) + 1 次增量 15s = 35s，绝不会变成 50s
    expect(rows[0]!.seconds).toBe(35);
  });

  it('ImageService.stats() 缓存统计结果并在 clear() 后自动失效', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vodhub-img-cache-'));
    try {
      let t = Date.UTC(2026, 11, 6, 12, 0, 0);
      const settings = new SettingsService(handle.db);
      const tmdb = new TmdbService(handle.db, settings, new Sealer('s'.repeat(32), null, 'tmdb'));
      const images = new ImageService(handle.db, tmdb, { dir, maxMb: 16, enabled: true, now: () => t });

      const f1 = join(dir, `${'a'.repeat(32)}-600.webp`);
      const f2 = join(dir, `${'b'.repeat(32)}-600.webp`);
      writeFileSync(f1, Buffer.alloc(100));

      const s1 = await images.stats();
      expect(s1).toEqual({ files: 1, bytes: 100 });

      // 缓存 TTL 内直接返回缓存值
      writeFileSync(f2, Buffer.alloc(200));
      expect(await images.stats()).toEqual({ files: 1, bytes: 100 });

      // 超过 60 秒 TTL 后重新扫描
      t += 61_000;
      expect(await images.stats()).toEqual({ files: 2, bytes: 300 });

      // clear() 后立即失效
      expect(await images.clear()).toBe(2);
      expect(await images.stats()).toEqual({ files: 0, bytes: 0 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
