import type { EpisodeRef, PlayCandidate } from '@vodhub/shared';
import { describe, expect, it } from 'vitest';
import {
  hasMultipleEpisodes,
  isInIntroWindow,
  isSingleMovie,
  pickFasterCandidate,
  shouldDefaultEpisodeList,
  splitCredits,
} from '../src/lib/playMode.ts';

function cand(over: Partial<PlayCandidate> & { lineId: number; sourceId: number; label: string }): PlayCandidate {
  return {
    lineName: over.label,
    sourceName: over.label,
    version: null,
    episodeId: 1,
    url: 'https://example.com/a.m3u8',
    rawUrl: 'https://example.com/a.m3u8',
    adFiltered: false,
    health: 'healthy',
    demoted: false,
    ...over,
  };
}

describe('playMode helpers', () => {
  describe('isSingleMovie & hasMultipleEpisodes', () => {
    it('treats finished 1-episode film or movie-category item as single movie', () => {
      expect(isSingleMovie(1, { isFinished: true, category: { id: 1, slug: 'movie', name: '电影' } })).toBe(true);
      expect(isSingleMovie(1, { isFinished: true, category: null })).toBe(true);
      expect(isSingleMovie(1, { isFinished: false, category: { id: 1, slug: 'movie', name: '电影' } })).toBe(true);
      expect(hasMultipleEpisodes(1)).toBe(false);
    });

    it('keeps ongoing 1-episode series out of single-movie mode so follow & skip stay available', () => {
      expect(isSingleMovie(1, { isFinished: false, category: { id: 2, slug: 'anime', name: '动漫' } }, '第01集')).toBe(false);
      expect(isSingleMovie(1, { isFinished: false, category: null }, '第1集')).toBe(false);
    });

    it('treats anime/theatrical films labeled 正片/HD as single movie even if isFinished is false', () => {
      expect(isSingleMovie(1, { isFinished: false, category: { id: 2, slug: 'anime', name: '动漫' } }, '正片')).toBe(true);
      expect(isSingleMovie(1, { isFinished: false, category: null }, 'HD中字')).toBe(true);
    });

    it('never treats multi-episode items as single movie', () => {
      expect(isSingleMovie(12, { isFinished: true, category: { id: 1, slug: 'movie', name: '电影' } })).toBe(false);
      expect(hasMultipleEpisodes(12)).toBe(true);
    });
  });

  describe('shouldDefaultEpisodeList', () => {
    it('uses grid for regular numbered episodes', () => {
      const eps: EpisodeRef[] = [
        { key: '1', label: '第01集' },
        { key: '2', label: '第02集' },
        { key: '3', label: '第03集' },
        { key: '4', label: '特别篇' },
      ];
      expect(shouldDefaultEpisodeList(eps)).toBe(false);
    });

    it('defaults to list when over 40% of episode labels are descriptive long titles', () => {
      const eps: EpisodeRef[] = [
        { key: '1', label: '20250105期 新春特辑' },
        { key: '2', label: '20250112期 冰雪挑战赛' },
        { key: '3', label: '20250119期 终极对决' },
        { key: '4', label: '花絮' },
      ];
      expect(shouldDefaultEpisodeList(eps)).toBe(true);
    });
  });

  describe('splitCredits', () => {
    it('splits mixed Chinese/English separators, trims, and removes duplicates', () => {
      expect(splitCredits('细田守 / 细田守, 芦田爱菜，冈田将生、役所广司')).toEqual([
        '细田守',
        '芦田爱菜',
        '冈田将生',
        '役所广司',
      ]);
      expect(splitCredits(null)).toEqual([]);
      expect(splitCredits('   ')).toEqual([]);
    });
  });

  describe('isInIntroWindow', () => {
    it('returns true only when pos is inside [1, introSec - 2)', () => {
      expect(isInIntroWindow(0.5, 90, 1400)).toBe(false);
      expect(isInIntroWindow(1, 90, 1400)).toBe(true);
      expect(isInIntroWindow(48, 90, 1400)).toBe(true);
      expect(isInIntroWindow(88, 90, 1400)).toBe(false);
      expect(isInIntroWindow(10, null, 1400)).toBe(false);
    });
  });

  describe('pickFasterCandidate', () => {
    it('picks a healthy non-demoted candidate that is at least 1.5x faster than current', () => {
      const list = [
        cand({ lineId: 1, sourceId: 10, label: '当前源' }),
        cand({ lineId: 2, sourceId: 20, label: '非凡源' }),
        cand({ lineId: 3, sourceId: 30, label: '挂掉的源', health: 'down' }),
      ];
      const liveSpeed = {
        1: { ok: true, bytesPerSec: 1_000_000, latencyMs: 300 },
        2: { ok: true, bytesPerSec: 2_500_000, latencyMs: 120 },
        3: { ok: true, bytesPerSec: 9_000_000, latencyMs: 80 },
      };
      const picked = pickFasterCandidate(list, 0, liveSpeed, {}, () => false);
      expect(picked?.index).toBe(1);
      expect(picked?.candidate.lineId).toBe(2);
    });

    it('returns null when no candidate is clearly faster', () => {
      const list = [
        cand({ lineId: 1, sourceId: 10, label: '当前源' }),
        cand({ lineId: 2, sourceId: 20, label: '次优源' }),
      ];
      const liveSpeed = {
        1: { ok: true, bytesPerSec: 2_000_000, latencyMs: 120 },
        2: { ok: true, bytesPerSec: 2_400_000, latencyMs: 110 },
      };
      expect(pickFasterCandidate(list, 0, liveSpeed, {}, () => false)).toBeNull();
    });
  });
});
