import type { EpisodeRef, PlayCandidate } from '@vodhub/shared';
import { describe, expect, it } from 'vitest';
import {
  evaluateSlowSample,
  hasMultipleEpisodes,
  isInIntroWindow,
  isSingleMovie,
  pickFasterCandidate,
  pickProbeCandidates,
  shouldAutoSwitchToProbed,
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
      expect(isSingleMovie(1, { isFinished: false, category: { id: 2, slug: 'anime', name: '动漫' } }, '第01集')).toBe(
        false,
      );
      expect(isSingleMovie(1, { isFinished: false, category: null }, '第1集')).toBe(false);
    });

    it('treats anime/theatrical films labeled 正片/HD as single movie even if isFinished is false', () => {
      expect(isSingleMovie(1, { isFinished: false, category: { id: 2, slug: 'anime', name: '动漫' } }, '正片')).toBe(
        true,
      );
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

  describe('slow-line background probe helpers', () => {
    it('triggers on 2 consecutive slow samples (< 256 KB/s) or 1 very slow sample (< 128 KB/s) and resets on fast sample', () => {
      // First moderately slow sample (201 KB/s) -> does not trigger yet
      const s1 = evaluateSlowSample(0, 201 * 1024);
      expect(s1).toEqual({ streak: 1, slow: false });
      // Fast sample resets streak
      const sFast = evaluateSlowSample(s1.streak, 600 * 1024);
      expect(sFast).toEqual({ streak: 0, slow: false });
      // Two consecutive moderately slow samples -> triggers
      const s2a = evaluateSlowSample(0, 201 * 1024);
      const s2b = evaluateSlowSample(s2a.streak, 195 * 1024);
      expect(s2b).toEqual({ streak: 2, slow: true });
      // Single very slow sample (< 128 KB/s) -> triggers immediately
      const sVerySlow = evaluateSlowSample(0, 90 * 1024);
      expect(sVerySlow.slow).toBe(true);
    });

    it('picks healthy non-demoted backup candidates prioritizing untested lines first', () => {
      const now = 1_700_000_000_000;
      const list = [
        cand({ lineId: 1, sourceId: 10, label: '当前源' }),
        cand({ lineId: 2, sourceId: 20, label: '已测过源' }),
        cand({ lineId: 3, sourceId: 30, label: '挂掉的源', health: 'down' }),
        cand({ lineId: 4, sourceId: 40, label: '未测新源' }),
        cand({ lineId: 5, sourceId: 50, label: '降级源', demoted: true }),
      ];
      const saved = { '20:d': { bps: 300 * 1024, at: now - 1000, n: 1 } };
      const picks = pickProbeCandidates(list, 0, saved, () => false, now, 3);
      expect(picks.map((p) => p.candidate.lineId)).toEqual([4, 2]);
    });

    it('auto-switches only when probed backup is >= 256 KB/s, >= 1.5x faster, and >= +150 KB/s faster', () => {
      const cA = cand({ lineId: 2, sourceId: 20, label: '魔都专线源' });
      const cB = cand({ lineId: 3, sourceId: 30, label: '量子源' });

      // 201 KB/s -> 1.8 MB/s: clearly faster -> switch
      const pick = shouldAutoSwitchToProbed(201 * 1024, [
        { index: 1, candidate: cA, result: { ok: true, bytesPerSec: 1.8 * 1024 * 1024, latencyMs: 120 } },
        { index: 2, candidate: cB, result: { ok: true, bytesPerSec: 900 * 1024, latencyMs: 180 } },
      ]);
      expect(pick?.index).toBe(1);
      expect(pick?.candidate.lineId).toBe(2);

      // 200 KB/s -> 310 KB/s: 1.55x but only +110 KB/s (< 150 KB/s margin) -> stay put
      expect(
        shouldAutoSwitchToProbed(200 * 1024, [
          { index: 1, candidate: cA, result: { ok: true, bytesPerSec: 310 * 1024, latencyMs: 150 } },
        ]),
      ).toBeNull();

      // Failed probe -> stay put
      expect(
        shouldAutoSwitchToProbed(100 * 1024, [
          { index: 1, candidate: cA, result: { ok: false, bytesPerSec: 0, latencyMs: 0, error: '超时' } },
        ]),
      ).toBeNull();
    });
  });
});
