import { addDays } from '@vodhub/shared';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { type DbHandle, openDb } from '../src/db/client.ts';
import { categories, favorites, sources, users, videoSources, videos, watchDays } from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';
import { creditFor, csvCell, FRESH_CAP_SEC, streaks } from '../src/services/stats.ts';
import { VideosAdminService } from '../src/services/videos-admin.ts';

let handle: DbHandle;
let app: FastifyInstance;
let clockOffset = 0;
const now = () => Date.now() + clockOffset;
/** 电视剧《长河》、动漫《长河少年》、电影《长河往事》（用来合并） */
let tv: number;
let anime: number;
let movie: number;

async function call(method: string, url: string, body?: unknown) {
  const res = await app.inject({ method: method as 'GET', url, payload: body as object | undefined });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}
const play = (videoId: number, epKey: string, positionSec: number, durationSec = 1000) =>
  call('PUT', '/api/history', {
    videoId,
    epKey,
    epLabel: `第${epKey.slice(1)}集`,
    lineId: null,
    positionSec,
    durationSec,
  });

beforeAll(async () => {
  handle = await openDb('memory:');
  await handle.migrate();
  await seed(handle.db);
  const cats = new Map((await handle.db.select().from(categories)).map((c) => [c.slug, c.id]));
  const [src] = await handle.db
    .insert(sources)
    .values({ name: '测试源', apiUrl: 'http://example.invalid/api' })
    .returning({ id: sources.id });
  const add = async (title: string, slug: string) => {
    const [v] = await handle.db
      .insert(videos)
      .values({ title, titleNorm: title, categoryId: cats.get(slug)!, latestEp: 10 })
      .returning({ id: videos.id });
    await handle.db
      .insert(videoSources)
      .values({ videoId: v!.id, sourceId: src!.id, remoteVodId: String(v!.id), remoteTitle: title });
    return v!.id;
  };
  tv = await add('长河', 'tv');
  anime = await add('长河少年', 'anime');
  movie = await add('长河往事', 'movie');
  app = await buildApp({ db: handle.db, sitePassword: '', cookieSecret: 'x'.repeat(32), cookieSecure: false, now });
});

afterAll(async () => {
  await app?.close();
  await handle?.close();
});

describe('观看时长计算', () => {
  const at = (sec: number) => new Date(1_000_000_000_000 + sec * 1000);
  const t = (sec: number) => at(sec).getTime();
  const next = (epKey: string, positionSec: number, durationSec = 1000) => ({
    videoId: 1,
    epKey,
    positionSec,
    durationSec,
  });

  it('正常播放按进度前进量计算', () => {
    expect(creditFor({ epKey: 'n1', positionSec: 100, updatedAt: at(0) }, next('n1', 115), t(15))).toEqual({
      seconds: 15,
      completed: false,
    });
  });

  it('拖动进度条最多按 2 倍速 + 5 秒计算；后退不算', () => {
    expect(creditFor({ epKey: 'n1', positionSec: 100, updatedAt: at(0) }, next('n1', 700), t(15)).seconds).toBe(35);
    expect(creditFor({ epKey: 'n1', positionSec: 500, updatedAt: at(0) }, next('n1', 100), t(15)).seconds).toBe(0);
  });

  it('间隔太久或第一次上报时最多记 20 秒', () => {
    expect(creditFor({ epKey: 'n1', positionSec: 100, updatedAt: at(0) }, next('n1', 400), t(3600)).seconds).toBe(
      FRESH_CAP_SEC,
    );
    expect(creditFor(null, next('n1', 400), t(0)).seconds).toBe(FRESH_CAP_SEC);
    expect(creditFor(null, next('n1', 8), t(0)).seconds).toBe(8);
  });

  it('换集时按新一集的进度算', () => {
    expect(creditFor({ epKey: 'n1', positionSec: 990, updatedAt: at(0) }, next('n2', 12), t(15))).toEqual({
      seconds: 12,
      completed: false,
    });
  });

  it('越过 90% 算看完一集，只算一次；太短的视频不算', () => {
    expect(creditFor({ epKey: 'n1', positionSec: 890, updatedAt: at(0) }, next('n1', 905), t(15))).toEqual({
      seconds: 15,
      completed: true,
    });
    expect(creditFor({ epKey: 'n1', positionSec: 905, updatedAt: at(0) }, next('n1', 920), t(15)).completed).toBe(
      false,
    );
    expect(creditFor({ epKey: 'n1', positionSec: 40, updatedAt: at(0) }, next('n1', 50, 55), t(15)).completed).toBe(
      false,
    );
  });

  it('连续观看天数', () => {
    const today = '2026-11-22';
    expect(streaks([], today)).toEqual({ current: 0, longest: 0 });
    // 今天还没看：从昨天往前数
    expect(streaks(['2026-11-19', '2026-11-20', '2026-11-21'], today)).toEqual({ current: 3, longest: 3 });
    expect(
      streaks(['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-21', '2026-11-22'], today),
    ).toEqual({ current: 2, longest: 4 });
    expect(streaks(['2026-11-19', '2026-11-20'], today)).toEqual({ current: 0, longest: 2 });
    // 跨月
    expect(streaks(['2026-02-28', '2026-03-01'], '2026-03-01')).toEqual({ current: 2, longest: 2 });
  });
});

describe('观看统计接口', () => {
  it('没有记录时 since 为 null，每日数据补零', async () => {
    const s = (await call('GET', '/api/stats?range=7')).body;
    expect(s.since).toBeNull();
    expect(s.daily).toHaveLength(7);
    expect(s.daily.every((d: { seconds: number }) => d.seconds === 0)).toBe(true);
    expect(s.daily[6].date).toBe(s.today);
    expect((await call('GET', '/api/stats?range=12')).status).toBe(400);
  });

  it('播放进度上报累计到当天、当片', async () => {
    await play(tv, 'n1', 100); // 第一次：最多 20 秒
    clockOffset += 15_000;
    await play(tv, 'n1', 130); // +30
    clockOffset += 15_000;
    await play(tv, 'n1', 905); // 拖动：+35，越过 90% 算看完
    clockOffset += 15_000;
    await play(tv, 'n2', 10); // 换集：+10
    clockOffset += 15_000;
    await play(anime, 'n1', 15); // 第一次：+15

    const s = (await call('GET', '/api/stats')).body;
    expect(s.range).toBe(30);
    expect(s.daily).toHaveLength(30);
    expect(s.since).toBe(s.today);
    expect(s.totals).toEqual({ seconds: 110, videos: 2, episodes: 3, completed: 1, activeDays: 1 });
    expect(s.streak).toEqual({ current: 1, longest: 1 });
    expect(s.daily.at(-1)).toEqual({ date: s.today, seconds: 110 });
    expect(s.top.map((t: { video: { id: number } }) => t.video.id)).toEqual([tv, anime]);
    expect(s.top[0]).toMatchObject({ seconds: 95, episodes: 2, lastDay: s.today });
    expect(s.categories).toEqual([
      { slug: 'tv', name: '电视剧', seconds: 95 },
      { slug: 'anime', name: '动漫', seconds: 15 },
    ]);
    expect(s.weekdays.reduce((a: number, b: number) => a + b, 0)).toBe(110);
  });

  it('按范围筛选；“全部”的每日数据取最近一年', async () => {
    const today = (await call('GET', '/api/stats')).body.today as string;
    // 补一条 40 天前、一条昨天的记录
    await handle.db.insert(watchDays).values([
      { userKey: 'owner', day: addDays(today, -40), videoId: movie, seconds: 600, episodes: ['n1'] },
      { userKey: 'owner', day: addDays(today, -1), videoId: tv, seconds: 120, episodes: ['n1'] },
    ]);
    const week = (await call('GET', '/api/stats?range=7')).body;
    expect(week.totals.seconds).toBe(230);
    expect(week.streak).toEqual({ current: 2, longest: 2 });
    expect(week.since).toBe(addDays(today, -40));
    const all = (await call('GET', '/api/stats?range=0')).body;
    expect(all.totals).toMatchObject({ seconds: 830, videos: 3, activeDays: 3 });
    expect(all.daily).toHaveLength(365);
  });

  it('后台用户列表显示近 30 天观看时长', async () => {
    const overview = (await call('GET', '/api/admin/users')).body;
    expect(overview.users[0]).toMatchObject({ key: 'owner', watch30: 230 });
  });

  it('删除观看记录不影响统计；清空统计只清自己的', async () => {
    await call('DELETE', `/api/history/${tv}`);
    expect((await call('GET', '/api/stats?range=0')).body.totals.seconds).toBe(830);
    await handle.db.insert(users).values({ key: 'u_other', username: 'other', displayName: 'other' });
    await handle.db.insert(watchDays).values({ userKey: 'u_other', day: '2026-01-01', videoId: tv, seconds: 50 });
    expect((await call('DELETE', '/api/stats')).status).toBe(200);
    const s = (await call('GET', '/api/stats')).body;
    expect(s.since).toBeNull();
    expect(s.totals.seconds).toBe(0);
    expect(await handle.db.select().from(watchDays).where(eq(watchDays.userKey, 'u_other'))).toHaveLength(1);
  });

  it('删除账号时一并删除收藏和统计', async () => {
    await handle.db.insert(favorites).values({ userKey: 'u_other', videoId: tv });
    await call('PATCH', '/api/account', {}); // 让用户缓存重新读取（u_other 是直接写进数据库的）
    expect((await call('DELETE', '/api/admin/users/u_other')).status).toBe(200);
    expect(await handle.db.select().from(watchDays).where(eq(watchDays.userKey, 'u_other'))).toHaveLength(0);
    expect(await handle.db.select().from(favorites).where(eq(favorites.userKey, 'u_other'))).toHaveLength(0);
  });
});

describe('收藏', () => {
  it('收藏、详情标记、列表、取消', async () => {
    expect((await call('GET', `/api/videos/${tv}`)).body.favorite).toBe(false);
    expect((await call('PUT', `/api/favorites/${tv}`)).body).toEqual({ favorite: true });
    clockOffset += 1000;
    expect((await call('PUT', `/api/favorites/${anime}`)).body).toEqual({ favorite: true });
    expect((await call('PUT', `/api/favorites/${anime}`)).status).toBe(200); // 重复收藏不报错
    expect((await call('PUT', '/api/favorites/999999')).status).toBe(404);
    expect((await call('GET', `/api/videos/${tv}`)).body.favorite).toBe(true);

    await play(anime, 'n3', 300);
    const list = (await call('GET', '/api/favorites')).body.items;
    expect(list.map((f: { video: { id: number } }) => f.video.id)).toEqual([anime, tv]);
    expect(list[0].history).toMatchObject({ epLabel: '第3集', positionSec: 300 });
    expect(list[1]).toMatchObject({ history: null, following: false });

    expect((await call('DELETE', `/api/favorites/${tv}`)).body).toEqual({ favorite: false });
    expect((await call('GET', '/api/favorites')).body.items).toHaveLength(1);
  });

  it('合并影片时收藏和统计跟着转过去', async () => {
    const today = (await call('GET', '/api/stats')).body.today as string;
    await call('PUT', `/api/favorites/${movie}`);
    await handle.db.delete(watchDays);
    await handle.db.insert(watchDays).values([
      { userKey: 'owner', day: today, videoId: anime, seconds: 100, episodes: ['n1', 'n2'], completed: 1 },
      { userKey: 'owner', day: today, videoId: movie, seconds: 50, episodes: ['n2', 'n3'], completed: 1 },
      { userKey: 'owner', day: addDays(today, -1), videoId: movie, seconds: 30, episodes: ['n1'] },
    ]);
    await new VideosAdminService(handle.db).merge(anime, movie);

    const favs = await handle.db.select().from(favorites).where(eq(favorites.userKey, 'owner'));
    expect(favs.map((f) => f.videoId)).toEqual([anime]);
    const days = await handle.db
      .select()
      .from(watchDays)
      .where(and(eq(watchDays.userKey, 'owner'), eq(watchDays.day, today)));
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ videoId: anime, seconds: 150, completed: 2 });
    expect([...days[0]!.episodes].sort()).toEqual(['n1', 'n2', 'n3']);
    expect((await handle.db.select().from(watchDays).where(eq(watchDays.videoId, anime))).length).toBe(2);
  });
});

describe('片库偏好：隐藏分类', () => {
  it('校验分类，至少保留一个', async () => {
    expect((await call('PATCH', '/api/account', { hiddenCategories: ['nope'] })).status).toBe(400);
    expect(
      (
        await call('PATCH', '/api/account', {
          hiddenCategories: ['tv', 'movie', 'variety', 'anime', 'documentary'],
        })
      ).status,
    ).toBe(400);
    const res = await call('PATCH', '/api/account', { hiddenCategories: ['anime', 'anime'] });
    expect(res.status).toBe(200);
    expect(res.body.hiddenCategories).toEqual(['anime']);
    expect((await call('GET', '/api/auth/me')).body.user.hiddenCategories).toEqual(['anime']);
  });

  it('首页和搜索不显示隐藏的分类，详情和分类页照常', async () => {
    const home = (await call('GET', '/api/home')).body;
    expect(home.latest.map((r: { category: { slug: string } }) => r.category.slug)).not.toContain('anime');
    const found = (await call('GET', `/api/search?q=${encodeURIComponent('长河')}`)).body;
    expect(found.items.map((v: { id: number }) => v.id)).toEqual([tv]);
    expect((await call('GET', `/api/videos/${anime}`)).status).toBe(200);

    await call('PATCH', '/api/account', { hiddenCategories: [] });
    const all = (await call('GET', `/api/search?q=${encodeURIComponent('长河')}`)).body;
    expect(all.items.map((v: { id: number }) => v.id).sort()).toEqual([tv, anime].sort());
  });
});

describe('收藏分组与备注', () => {
  it('建分组、放进分组、写备注；校验；删除分组后收藏回到未分组', async () => {
    await call('PUT', `/api/favorites/${tv}`);
    expect((await call('POST', '/api/favorite-folders', { name: '  ' })).status).toBe(400);
    expect((await call('POST', '/api/favorite-folders', { name: '很长'.repeat(11) })).status).toBe(400);
    const a = await call('POST', '/api/favorite-folders', { name: '周末补' });
    expect(a.status).toBe(201);
    expect((await call('POST', '/api/favorite-folders', { name: '周末补' })).status).toBe(400); // 重名
    const folderId = a.body.id as number;

    expect((await call('PATCH', `/api/favorites/${tv}`, { folderId, note: '  第二季开始好看  ' })).status).toBe(200);
    expect((await call('PATCH', `/api/favorites/${tv}`, { note: 'x'.repeat(201) })).status).toBe(400);
    expect((await call('PATCH', `/api/favorites/${tv}`, { folderId: 999999 })).status).toBe(400);
    expect((await call('PATCH', '/api/favorites/999999', { note: 'a' })).status).toBe(404);

    let data = (await call('GET', '/api/favorites')).body;
    expect(data.folders).toEqual([{ id: folderId, name: '周末补', count: 1 }]);
    expect(data.items.find((f: { video: { id: number } }) => f.video.id === tv)).toMatchObject({
      folderId,
      note: '第二季开始好看',
    });

    expect((await call('PATCH', `/api/favorite-folders/${folderId}`, { name: '下饭' })).status).toBe(200);
    expect((await call('GET', '/api/favorites')).body.folders[0].name).toBe('下饭');

    expect((await call('DELETE', `/api/favorite-folders/${folderId}`)).status).toBe(200);
    data = (await call('GET', '/api/favorites')).body;
    expect(data.folders).toEqual([]);
    expect(data.items.find((f: { video: { id: number } }) => f.video.id === tv)).toMatchObject({
      folderId: null,
      note: '第二季开始好看',
    });
  });
});

describe('年度回顾与导出', () => {
  it('按年汇总：月份、最多的一天、新剧、连续天数', async () => {
    await handle.db.delete(watchDays);
    await handle.db.insert(watchDays).values([
      { userKey: 'owner', day: '2024-12-30', videoId: tv, seconds: 600, episodes: ['n1'] },
      { userKey: 'owner', day: '2025-01-02', videoId: tv, seconds: 1200, episodes: ['n2'], completed: 1 },
      { userKey: 'owner', day: '2025-01-03', videoId: anime, seconds: 3000, episodes: ['n1', 'n2'], completed: 2 },
      { userKey: 'owner', day: '2025-01-04', videoId: anime, seconds: 900, episodes: ['n3'] },
      { userKey: 'owner', day: '2025-03-10', videoId: anime, seconds: 30, episodes: ['n4'] },
    ]);
    const r = (await call('GET', '/api/stats/year?year=2025')).body;
    expect(r.year).toBe(2025);
    expect(r.years).toEqual([2025, 2024]);
    expect(r.totals).toEqual({ seconds: 5130, videos: 2, episodes: 5, completed: 3, activeDays: 3 });
    expect(r.longestStreak).toBe(3);
    expect(r.monthly[0]).toBe(5100);
    expect(r.monthly[2]).toBe(30);
    expect(r.busiestDay).toEqual({ date: '2025-01-03', seconds: 3000 });
    expect(r.busiestMonth).toBe(1);
    expect(r.top.map((t: { video: { id: number } }) => t.video.id)).toEqual([anime, tv]);
    expect(r.firstWatch).toMatchObject({ date: '2025-01-02', video: { id: tv } });
    expect(r.newShows).toBe(1); // 长河 2024 年就看过
    expect((await call('GET', '/api/stats/year?year=1999')).status).toBe(400);

    const empty = (await call('GET', '/api/stats/year?year=2023')).body;
    expect(empty.totals.seconds).toBe(0);
    expect(empty.busiestDay).toBeNull();
    expect(empty.firstWatch).toBeNull();
  });

  it('导出 CSV：带 BOM、按日期排序、可直接用 Excel 打开', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/stats/export.csv' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch('text/csv');
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="vodhub-stats-\d{8}\.csv"/);
    const text = res.body;
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const lines = text.slice(1).trim().split('\r\n');
    expect(lines[0]).toBe('日期,影片ID,片名,分类,观看分钟,观看秒数,看过的集,看完集数');
    expect(lines).toHaveLength(6);
    expect(lines[1]).toBe(`2024-12-30,${tv},长河,电视剧,10.0,600,n1,0`);
    expect(lines[3]).toBe(`2025-01-03,${anime},长河少年,动漫,50.0,3000,n1 n2,2`);
  });

  it('CSV 单元格转义，防公式注入', () => {
    expect(csvCell('普通')).toBe('普通');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('a"b')).toBe('"a""b"');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('-12.5')).toBe('-12.5');
    expect(csvCell('-x')).toBe("'-x");
  });
});
