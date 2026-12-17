import { normalizeTitle } from '@vodhub/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DbHandle, openDb } from '../src/db/client.ts';
import { categories, videos } from '../src/db/schema.ts';
import { seed } from '../src/db/seed.ts';
import { TmdbService } from '../src/meta/tmdb.ts';
import { Sealer } from '../src/notify/secrets.ts';
import { SettingsService } from '../src/services/settings.ts';

describe('纪录片分类与 TMDB 双类型匹配', () => {
  let handle: DbHandle;
  let docCatId: number;
  let settings: SettingsService;
  const sealer = new Sealer('s'.repeat(32), null, 'tmdb');

  beforeAll(async () => {
    handle = await openDb('memory:');
    await handle.migrate();
    await seed(handle.db);
    settings = new SettingsService(handle.db);
    await settings.setTmdb({ keyEnc: sealer.seal('test-tmdb-key') });
    const [doc] = await handle.db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.slug, 'documentary'));
    expect(doc).toBeDefined();
    docCatId = doc!.id;
  });

  afterAll(async () => {
    await handle.close();
  });

  function jsonRes(body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }

  it('单集纪录电影优先匹配 TMDB movie，多集纪录剧集优先匹配 TMDB tv，找不到时回退另一类型', async () => {
    const requested: string[] = [];
    const mockFetch = async (url: string) => {
      const u = new URL(url);
      requested.push(u.pathname);
      const q = u.searchParams.get('query') ?? '';

      if (u.pathname === '/3/search/movie' && q === '徒手攀岩') {
        return jsonRes({ results: [{ id: 515042, title: '徒手攀岩', release_date: '2018-09-28' }] });
      }
      if (u.pathname === '/3/movie/515042') {
        return jsonRes({ id: 515042, title: '徒手攀岩', vote_average: 8.1, overview: '攀岩纪录电影' });
      }

      if (u.pathname === '/3/search/tv' && q === '地球脉动') {
        return jsonRes({ results: [{ id: 1044, name: '地球脉动', first_air_date: '2006-03-05' }] });
      }
      if (u.pathname === '/3/tv/1044') {
        return jsonRes({
          id: 1044,
          name: '地球脉动',
          vote_average: 8.6,
          overview: '自然纪录剧集',
          number_of_seasons: 1,
        });
      }
      if (u.pathname === '/3/tv/1044/season/1') {
        return jsonRes({ episodes: [{ episode_number: 1, air_date: '2006-03-05' }] });
      }

      if (u.pathname === '/3/search/movie' && q === '航拍中国') {
        return jsonRes({ results: [] });
      }
      if (u.pathname === '/3/search/tv' && q === '航拍中国') {
        return jsonRes({ results: [{ id: 90123, name: '航拍中国', first_air_date: '2017-01-28' }] });
      }
      if (u.pathname === '/3/tv/90123') {
        return jsonRes({
          id: 90123,
          name: '航拍中国',
          vote_average: 8.8,
          overview: '航拍纪录剧集',
          number_of_seasons: 1,
        });
      }
      if (u.pathname === '/3/tv/90123/season/1') {
        return jsonRes({ episodes: [{ episode_number: 1, air_date: '2017-01-28' }] });
      }

      return jsonRes({ results: [] });
    };

    const [film] = await handle.db
      .insert(videos)
      .values({
        title: '徒手攀岩',
        titleNorm: normalizeTitle('徒手攀岩'),
        year: 2018,
        categoryId: docCatId,
        latestEp: 1,
        isFinished: true,
      })
      .returning();

    const [series] = await handle.db
      .insert(videos)
      .values({
        title: '地球脉动',
        titleNorm: normalizeTitle('地球脉动'),
        year: 2006,
        categoryId: docCatId,
        latestEp: 11,
        isFinished: true,
      })
      .returning();

    const [fallbackSeries] = await handle.db
      .insert(videos)
      .values({
        title: '航拍中国',
        titleNorm: normalizeTitle('航拍中国'),
        year: 2017,
        categoryId: docCatId,
        latestEp: 1,
        isFinished: false,
      })
      .returning();

    const tmdb = new TmdbService(handle.db, settings, sealer, { fetch: mockFetch, delayMs: 0 });
    await tmdb.run(10);

    const [filmRow] = await handle.db.select().from(videos).where(eq(videos.id, film!.id));
    const [seriesRow] = await handle.db.select().from(videos).where(eq(videos.id, series!.id));
    const [fallbackRow] = await handle.db.select().from(videos).where(eq(videos.id, fallbackSeries!.id));

    expect(filmRow?.tmdbType).toBe('movie');
    expect(filmRow?.tmdbId).toBe(515042);
    expect(seriesRow?.tmdbType).toBe('tv');
    expect(seriesRow?.tmdbId).toBe(1044);
    expect(fallbackRow?.tmdbType).toBe('tv');
    expect(fallbackRow?.tmdbId).toBe(90123);
    expect(requested).toContain('/3/search/movie');
    expect(requested).toContain('/3/search/tv');
  });
});
