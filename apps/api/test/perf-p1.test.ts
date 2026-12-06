import { normalizeTitle } from '@vodhub/shared';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CmsVod } from '../src/collector/applecms.ts';
import { Collector, type Logger, titlePinyin } from '../src/collector/collector.ts';
import { type DbHandle, openDb } from '../src/db/client.ts';
import {
  categories,
  episodes,
  mergeCandidates,
  playLines,
  sourceCategories,
  sources,
  subscriptions,
  videoSources,
  videos,
} from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';
import { FollowService } from '../src/follow/service.ts';
import { HealthService } from '../src/health/service.ts';
import { HlsProxy } from '../src/hls/proxy.ts';
import { NotifyService } from '../src/notify/service.ts';
import { AdminService } from '../src/services/admin.ts';
import { CatalogService } from '../src/services/catalog.ts';
import { MergeService } from '../src/services/merges.ts';
import { RecommendService } from '../src/services/recommend.ts';
import { SettingsService } from '../src/services/settings.ts';
import { VideosAdminService } from '../src/services/videos-admin.ts';

const quiet: Logger = { info() {}, warn() {}, error() {} };

let handle: DbHandle;
let tvId: number;
let movieId: number;
let sourceA: typeof sources.$inferSelect;
let sourceB: typeof sources.$inferSelect;

beforeAll(async () => {
  handle = await openDb('memory:');
  await handle.migrate();
  await seed(handle.db);
  const cats = await handle.db.select().from(categories);
  tvId = cats.find((c) => c.slug === 'tv')!.id;
  movieId = cats.find((c) => c.slug === 'movie')!.id;

  const [sA] = await handle.db
    .insert(sources)
    .values({ name: '测试源A', apiUrl: 'http://sa.test/api.php', weight: 100, requestIntervalMs: 0 })
    .returning();
  const [sB] = await handle.db
    .insert(sources)
    .values({ name: '测试源B', apiUrl: 'http://sb.test/api.php', weight: 50, requestIntervalMs: 0 })
    .returning();
  sourceA = sA!;
  sourceB = sB!;
});

afterAll(async () => {
  await handle?.close();
});

function makeVod(
  partial: Partial<CmsVod> & { remoteId: string; title: string; playFrom: string; playUrl: string },
): CmsVod {
  return {
    remoteTypeId: 13,
    typeName: '国产剧',
    year: 2026,
    area: '中国大陆',
    lang: '国语',
    genres: '剧情,悬疑',
    director: '导演甲',
    actors: '演员甲,演员乙',
    description: '测试简介',
    poster: null,
    remarks: '更新中',
    isEnd: false,
    totalEps: null,
    doubanId: null,
    aliases: [],
    updatedAt: new Date('2026-11-01T10:00:00Z'),
    ...partial,
  };
}

describe('P1 迁移索引与精简下线表清理', () => {
  it('0012 迁移创建的索引与唯一约束全部生效，且 0013 清理了下线的表与列', async () => {
    const res = (await handle.db.execute(sql`
      select indexname, indexdef
      from pg_indexes
      where schemaname = 'public'
    `)) as { rows: { indexname: string; indexdef: string }[] };
    const defs = new Map(res.rows.map((r) => [r.indexname, r.indexdef]));

    expect(defs.has('episodes_line_sort_idx')).toBe(false);
    expect(defs.get('episodes_line_sort_uq')).toContain('UNIQUE INDEX');
    expect(defs.get('videos_douban_id_idx')).toContain('WHERE (douban_id IS NOT NULL)');
    expect(defs.get('videos_aliases_gin_idx')).toContain('USING gin');
    expect(defs.get('videos_actors_trgm_idx')).toContain('gin_trgm_ops');
    expect(defs.get('videos_genres_trgm_idx')).toContain('gin_trgm_ops');
    expect(defs.get('videos_director_trgm_idx')).toContain('gin_trgm_ops');
    expect(defs.has('video_sources_source_type_idx')).toBe(true);

    const tablesRes = (await handle.db.execute(sql`
      select tablename
      from pg_tables
      where schemaname = 'public'
    `)) as { rows: { tablename: string }[] };
    const tableSet = new Set(tablesRes.rows.map((r) => r.tablename));
    expect(tableSet.has('line_speeds')).toBe(false);
    expect(tableSet.has('invites')).toBe(false);
    expect(tableSet.has('ad_fingerprints')).toBe(false);
    expect(tableSet.has('ad_fingerprint_videos')).toBe(false);

    const userColsRes = (await handle.db.execute(sql`
      select column_name
      from information_schema.columns
      where table_schema = 'public' and table_name = 'users'
    `)) as { rows: { column_name: string }[] };
    expect(userColsRes.rows.map((r) => r.column_name)).not.toContain('invite_id');
  });
});

describe('P0 merges.ts 反向包含与去永真验证', () => {
  it('反向短片名包含匹配生效，且不会因空串/单字/永真条件把无关影片扫进来', async () => {
    const settings = new SettingsService(handle.db);
    const videosAdmin = new VideosAdminService(handle.db);
    const merges = new MergeService(handle.db, settings, videosAdmin);

    const addVid = async (
      title: string,
      opts: { titleNorm?: string; titlePinyin?: string; srcId?: number; actors?: string } = {},
    ) => {
      const norm = opts.titleNorm ?? normalizeTitle(title);
      const py = opts.titlePinyin ?? (norm ? titlePinyin(title).full : '');
      const [row] = await handle.db
        .insert(videos)
        .values({
          title,
          titleNorm: norm,
          titlePinyin: py,
          year: 2025,
          categoryId: tvId,
          actors: opts.actors ?? '张三,李四',
        })
        .returning();
      await handle.db.insert(videoSources).values({
        videoId: row!.id,
        sourceId: opts.srcId ?? sourceA.id,
        remoteVodId: `m_${row!.id}`,
        remoteTitle: title,
      });
      return row!;
    };

    // 旧短片名（长度 >= 2），放最前面（id 最小）
    const shortOld = await addVid('长河', { titlePinyin: '' });
    // 容易被缺 char_length 限制的 SQL 误伤的 1 字 / 空串旧记录
    await addVid('长', { titleNorm: '长', titlePinyin: '' });
    await addVid('空标题占位', { titleNorm: '', titlePinyin: '' });
    // 插入 25 部完全无关的影片（id 夹在 shortOld 和新长片名之间）：
    // 若 SQL 退化为永真条件且无 titlePinyin，orderBy(desc(id)).limit(20) 会把 shortOld 挤出候选集！
    for (let i = 0; i < 25; i++) {
      await addVid(`无关宇宙探险${i}`, { titlePinyin: '', actors: '完全不同的人' });
    }

    // 新片名包含旧短片名，且刻意清空 titlePinyin 以测试 LIKE 反向包含分支
    const longNew = await addVid('长河往事', { titlePinyin: '', srcId: sourceB.id });

    const found = await merges.findFor(longNew);
    expect(found).toBe(1);

    const pending = await handle.db.select().from(mergeCandidates).where(eq(mergeCandidates.videoId, longNew.id));
    expect(pending).toHaveLength(1);
    expect(pending[0]!.targetId).toBe(shortOld.id);
    expect(pending[0]!.reasons).toContain('片名部分匹配');
  });
});

describe('P1 collector.ts 原位差量 Upsert 与 onChange', () => {
  it('剧集从 2 集增量到 3 集时原 playLines.id 与 episodes.id 不变，多余线路/集数正确清理', async () => {
    const collector = new Collector(handle.db, quiet);
    let changeEvents = 0;
    collector.onChange(() => {
      changeEvents++;
    });

    // 首次入库：含重复同名线路（应保留首条）与另一条线路
    const r1 = await collector.upsertVod(
      sourceA,
      makeVod({
        remoteId: 'inc-100',
        title: '原位更新测试剧',
        playFrom: '主线m3u8$$$主线m3u8$$$副线m3u8',
        playUrl:
          '第01集$https://cdn.test/a/1.m3u8#第02集$https://cdn.test/a/2.m3u8' +
          '$$$第01集$https://dup.test/1.m3u8' +
          '$$$第01集$https://cdn.test/b/1.m3u8',
        updatedAt: new Date('2026-11-10T10:00:00Z'),
      }),
      tvId,
    );
    expect(r1).toBe('added');
    expect(changeEvents).toBe(1);

    const [vs] = await handle.db
      .select()
      .from(videoSources)
      .where(and(eq(videoSources.sourceId, sourceA.id), eq(videoSources.remoteVodId, 'inc-100')));
    const lines1 = await handle.db
      .select()
      .from(playLines)
      .where(eq(playLines.videoSourceId, vs!.id))
      .orderBy(asc(playLines.sort));
    expect(lines1.map((l) => l.name)).toEqual(['主线m3u8', '副线m3u8']);
    const mainLineId = lines1[0]!.id;
    const subLineId = lines1[1]!.id;

    const eps1 = await handle.db
      .select()
      .from(episodes)
      .where(eq(episodes.lineId, mainLineId))
      .orderBy(asc(episodes.sort));
    expect(eps1.map((e) => e.url)).toEqual(['https://cdn.test/a/1.m3u8', 'https://cdn.test/a/2.m3u8']);
    const ep1Id = eps1[0]!.id;
    const ep2Id = eps1[1]!.id;

    // 相同 updatedAt 不重写，不触发 onChange
    const rUnchanged = await collector.upsertVod(
      sourceA,
      makeVod({
        remoteId: 'inc-100',
        title: '原位更新测试剧',
        playFrom: '主线m3u8',
        playUrl: '第01集$https://cdn.test/a/1.m3u8',
        updatedAt: new Date('2026-11-10T10:00:00Z'),
      }),
      tvId,
    );
    expect(rUnchanged).toBe('unchanged');
    expect(changeEvents).toBe(1);

    // 增量更新：主线从 2 集增至 3 集（且第 2 集地址更新），副线移除，新增第三条线
    const r2 = await collector.upsertVod(
      sourceA,
      makeVod({
        remoteId: 'inc-100',
        title: '原位更新测试剧',
        playFrom: '新线m3u8$$$主线m3u8',
        playUrl:
          '第01集$https://cdn.test/c/1.m3u8' +
          '$$$第01集$https://cdn.test/a/1.m3u8#第02集$https://cdn.test/a/2-new.m3u8#第03集$https://cdn.test/a/3.m3u8',
        updatedAt: new Date('2026-11-11T10:00:00Z'),
      }),
      tvId,
    );
    expect(r2).toBe('updated');
    expect(changeEvents).toBe(2);

    const lines2 = await handle.db
      .select()
      .from(playLines)
      .where(eq(playLines.videoSourceId, vs!.id))
      .orderBy(asc(playLines.sort));
    expect(lines2.map((l) => l.name)).toEqual(['新线m3u8', '主线m3u8']);
    expect(lines2.find((l) => l.name === '主线m3u8')!.id).toBe(mainLineId);
    expect(lines2.some((l) => l.id === subLineId)).toBe(false);

    const eps2 = await handle.db
      .select()
      .from(episodes)
      .where(eq(episodes.lineId, mainLineId))
      .orderBy(asc(episodes.sort));
    expect(eps2).toHaveLength(3);
    expect(eps2[0]!.id).toBe(ep1Id);
    expect(eps2[1]!.id).toBe(ep2Id);
    expect(eps2[1]!.url).toBe('https://cdn.test/a/2-new.m3u8');
    expect(eps2[2]!.url).toBe('https://cdn.test/a/3.m3u8');

    // 缩减集数：主线从 3 集缩减回 1 集，第 1 集 ID 仍不变，第 2/3 集被清理
    const r3 = await collector.upsertVod(
      sourceA,
      makeVod({
        remoteId: 'inc-100',
        title: '原位更新测试剧',
        playFrom: '主线m3u8',
        playUrl: '第01集$https://cdn.test/a/1.m3u8',
        updatedAt: new Date('2026-11-12T10:00:00Z'),
      }),
      tvId,
    );
    expect(r3).toBe('updated');
    const eps3 = await handle.db
      .select()
      .from(episodes)
      .where(eq(episodes.lineId, mainLineId))
      .orderBy(asc(episodes.sort));
    expect(eps3).toHaveLength(1);
    expect(eps3[0]!.id).toBe(ep1Id);
  });
});

describe('P1 videos-admin / recommend / admin / catalog 优化验证', () => {
  it('videos-admin.merge 保留最大提醒基线、清理 merge_candidates、触发 onChange，且 list 正确转义 LIKE', async () => {
    let changed = 0;
    const videosAdmin = new VideosAdminService(handle.db);
    videosAdmin.onChange(() => {
      changed++;
    });

    const [vSpecial] = await handle.db
      .insert(videos)
      .values({ title: '特价100%_影片', titleNorm: normalizeTitle('特价100%_影片'), categoryId: movieId })
      .returning();
    const [vNormal] = await handle.db
      .insert(videos)
      .values({ title: '普通电影ABC', titleNorm: normalizeTitle('普通电影ABC'), categoryId: movieId })
      .returning();

    // 搜索 '%' 和 '_' 必须按字面匹配，不能把所有普通影片都搜出来
    const resPct = await videosAdmin.list('%', 1, 50);
    expect(resPct.items.map((x) => x.id)).toContain(vSpecial!.id);
    expect(resPct.items.map((x) => x.id)).not.toContain(vNormal!.id);

    const resUnderscore = await videosAdmin.list('_', 1, 50);
    expect(resUnderscore.items.map((x) => x.id)).toContain(vSpecial!.id);
    expect(resUnderscore.items.map((x) => x.id)).not.toContain(vNormal!.id);

    // 合并订阅基线验证
    const [target] = await handle.db
      .insert(videos)
      .values({ title: '合并目标剧', titleNorm: '合并目标剧', categoryId: tvId, latestEp: 10 })
      .returning();
    const [from] = await handle.db
      .insert(videos)
      .values({ title: '合并来源剧', titleNorm: '合并来源剧', categoryId: tvId, latestEp: 10 })
      .returning();
    const [third] = await handle.db
      .insert(videos)
      .values({ title: '合并关联第三剧', titleNorm: '合并关联第三剧', categoryId: tvId })
      .returning();

    await handle.db.insert(videoSources).values([
      { videoId: target!.id, sourceId: sourceA.id, remoteVodId: 'merge-t', remoteTitle: '合并目标剧' },
      { videoId: from!.id, sourceId: sourceB.id, remoteVodId: 'merge-f', remoteTitle: '合并来源剧' },
    ]);

    // u_both: 同时追了两部，from 基线更大
    // u_null: target 的 seenLatestEp 为 null，from 有值；target 的 lastNotifiedEp 更大
    // u_only_from: 只追了 from，应直接迁移到 target
    await handle.db.insert(subscriptions).values([
      { userKey: 'u_both', videoId: target!.id, lastNotifiedEp: 3, seenLatestEp: 2, finishedNotified: false },
      { userKey: 'u_both', videoId: from!.id, lastNotifiedEp: 8, seenLatestEp: 6, finishedNotified: true },
      { userKey: 'u_null', videoId: target!.id, lastNotifiedEp: 9, seenLatestEp: null, finishedNotified: false },
      { userKey: 'u_null', videoId: from!.id, lastNotifiedEp: 4, seenLatestEp: 5, finishedNotified: false },
      { userKey: 'u_only_from', videoId: from!.id, lastNotifiedEp: 7, seenLatestEp: 7, finishedNotified: false },
    ]);

    await handle.db.insert(mergeCandidates).values([
      { videoId: from!.id, targetId: target!.id, score: 0.9, reasons: ['测试'] },
      { videoId: third!.id, targetId: from!.id, score: 0.8, reasons: ['测试2'] },
    ]);

    await videosAdmin.merge(target!.id, from!.id);
    expect(changed).toBe(1);

    const subs = await handle.db.select().from(subscriptions).where(eq(subscriptions.videoId, target!.id));
    const byUser = new Map(subs.map((s) => [s.userKey, s]));
    expect(byUser.get('u_both')).toMatchObject({ lastNotifiedEp: 8, seenLatestEp: 6, finishedNotified: true });
    expect(byUser.get('u_null')).toMatchObject({ lastNotifiedEp: 9, seenLatestEp: 5, finishedNotified: false });
    expect(byUser.get('u_only_from')).toMatchObject({ lastNotifiedEp: 7, seenLatestEp: 7, finishedNotified: false });

    const leftoverCandidates = await handle.db
      .select()
      .from(mergeCandidates)
      .where(sql`${mergeCandidates.videoId} = ${from!.id} or ${mergeCandidates.targetId} = ${from!.id}`);
    expect(leftoverCandidates).toHaveLength(0);

    // split 也应触发 onChange
    const [vsFrom] = await handle.db
      .select()
      .from(videoSources)
      .where(and(eq(videoSources.videoId, target!.id), eq(videoSources.sourceId, sourceB.id)));
    const splitId = await videosAdmin.split(vsFrom!.id);
    expect(splitId).toBeGreaterThan(0);
    expect(changed).toBe(2);
  });

  it('recommend.clearAll 清空缓存，admin GROUP BY 统计与 onChange，catalog.home 正确返回', async () => {
    const settings = new SettingsService(handle.db);
    const collector = new Collector(handle.db, quiet);
    const health = new HealthService(handle.db, collector);
    const notify = new NotifyService(handle.db, settings, { secretKey: 'x'.repeat(32) });
    const follow = new FollowService(handle.db, collector, health, notify);
    const proxy = new HlsProxy(handle.db, settings, 'x'.repeat(32));
    const people = { timezone: async () => 'Asia/Shanghai', hiddenCategories: async () => [] as string[] };
    const catalog = new CatalogService(handle.db, settings, proxy, health, follow, people);
    const recommend = new RecommendService(handle.db, people);

    let adminChanged = 0;
    const admin = new AdminService(handle.db, collector, health, () => {
      adminChanged++;
    });

    // 为 sourceA 添加分类并核对 GROUP BY 统计
    const [sTemp] = await handle.db
      .insert(sources)
      .values({ name: '聚合统计源', apiUrl: 'http://agg.test/api.php', weight: 10, requestIntervalMs: 0 })
      .returning();
    await handle.db.insert(sourceCategories).values([
      { sourceId: sTemp!.id, remoteTypeId: 101, remoteName: '国产剧', categoryId: tvId },
      { sourceId: sTemp!.id, remoteTypeId: 102, remoteName: '伦理片', categoryId: null },
    ]);
    const [vAgg] = await handle.db
      .insert(videos)
      .values({
        title: '聚合测试片',
        titleNorm: '聚合测试片',
        categoryId: tvId,
        genres: '悬疑,犯罪',
        actors: '张译,王骁',
      })
      .returning();
    const [vSim] = await handle.db
      .insert(videos)
      .values({
        title: '聚合相似片',
        titleNorm: '聚合相似片',
        categoryId: tvId,
        genres: '悬疑,犯罪',
        actors: '张译,王骁',
      })
      .returning();
    await handle.db.insert(videoSources).values([
      { videoId: vAgg!.id, sourceId: sTemp!.id, remoteVodId: 'agg-1', remoteTitle: '聚合测试片', remoteTypeId: 101 },
      { videoId: vSim!.id, sourceId: sTemp!.id, remoteVodId: 'agg-2', remoteTitle: '聚合相似片', remoteTypeId: 102 },
    ]);

    const srcList = await admin.listSources();
    expect(srcList.find((s) => s.id === sTemp!.id)).toMatchObject({
      categoriesTotal: 2,
      categoriesMapped: 1,
      videoCount: 2,
    });
    const srcCats = await admin.sourceCategories(sTemp!.id);
    expect(srcCats).toMatchObject([
      { remoteTypeId: 101, collected: 1 },
      { remoteTypeId: 102, collected: 1 },
    ]);

    // 推荐缓存命中 → clearAll 清空后重新查询
    const simBefore = await recommend.similar(vAgg!.id, 'owner');
    expect(simBefore.map((x) => x.id)).toContain(vSim!.id);

    // 首页能查到聚合测试片
    const home = await catalog.home('owner');
    const tvBlock = home.latest.find((b) => b.category.slug === 'tv');
    expect(tvBlock?.items.some((v) => v.id === vAgg!.id)).toBe(true);

    // 清理未绑定分类 102 触发 onChange，且 clearAll 后推荐不再包含已删影片 vSim
    const purged = await admin.purgeCategories(sTemp!.id, [102]);
    expect(purged).toMatchObject({ entries: 1, videosDeleted: 1, videosKept: 0 });
    expect(adminChanged).toBe(1);

    // 未 clearAll 前命中旧缓存
    expect((await recommend.similar(vAgg!.id, 'owner')).map((x) => x.id)).toContain(vSim!.id);
    recommend.clearAll();
    expect((await recommend.similar(vAgg!.id, 'owner')).map((x) => x.id)).not.toContain(vSim!.id);

    // 删源触发 onChange
    await admin.deleteSource(sTemp!.id);
    expect(adminChanged).toBe(2);
  });
});
