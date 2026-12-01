import { speedKey, type EpisodeRef, type PlayCandidate, type VideoDetail } from '@vodhub/shared';
import type { SpeedResult } from './speedtest.ts';

const SHORT_EP = /^第?\s*0*(\d{1,4})\s*[集话話回]?$/;
const MOVIE_LABEL = /^(正片|电影|剧场版|hd|bd|tc|ts|cam|4k|1080p|720p|蓝光|高清|超清|抢先|国语|粤语|中字)/i;

/**
 * 已完结的单集电影（或归属 movie 分类、或单集标签为“正片/HD/蓝光”等剧场版）：
 * 隐藏「追剧（新集提醒）」「选集」「跳过片头片尾」「自动下一集」。
 * 刚开播仅 1 集的连载剧（如“第01集”、isFinished=false 且非 movie 分类）不视为单集电影。
 */
export function isSingleMovie(
  episodeCount: number,
  video: Pick<VideoDetail['video'], 'isFinished' | 'category'> | null | undefined,
  episodeLabel?: string,
): boolean {
  if (episodeCount > 1) return false;
  if (episodeLabel && MOVIE_LABEL.test(episodeLabel.trim())) return true;
  if (!video) return episodeCount <= 1;
  return video.isFinished || video.category?.slug === 'movie';
}

export function hasMultipleEpisodes(episodeCount: number): boolean {
  return episodeCount > 1;
}

/** 超过 40% 的集名去掉“第X集”后仍大于 4 字（如综艺期数/副标题），默认用标题列表视图 */
export function shouldDefaultEpisodeList(episodes: EpisodeRef[]): boolean {
  if (!episodes.length) return false;
  let longCount = 0;
  for (const ep of episodes) {
    const trimmed = ep.label.trim();
    const short = SHORT_EP.exec(trimmed)?.[1] ?? trimmed;
    if ([...short].length > 4) longCount += 1;
  }
  return longCount / episodes.length > 0.4;
}

/** 将“导演 / 主演”字符串按常见中英文分隔符拆为去重后的可点击标签列表 */
export function splitCredits(raw: string | null | undefined, limit = 12): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，、/|｜]+/)) {
    const name = part.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= limit) break;
  }
  return out;
}

/** 当前播放进度是否处于片头跳过胶囊的展示窗口 [1s, introSec - 2s) */
export function isInIntroWindow(pos: number, introSec: number | null, dur: number): boolean {
  if (!introSec || introSec <= 2) return false;
  if (dur > 0 && introSec >= dur) return false;
  return pos >= 1 && pos < introSec - 2;
}

export interface FasterCandidate {
  index: number;
  candidate: PlayCandidate;
  bytesPerSec: number;
}

/**
 * 卡顿检测时，从其余候选线路里挑选一条健康、未降级且明显更快（≥ 1.5 倍速）的线路。
 * 优先使用本次会话测速结果，没有则回退到本机/同步保存的测速记录。
 */
export function pickFasterCandidate(
  candidates: PlayCandidate[],
  currentIdx: number,
  liveSpeeds: Record<number, SpeedResult | 'pending'>,
  savedSpeeds: Record<string, { bps: number }>,
  usesProxy: (index: number) => boolean,
): FasterCandidate | null {
  const cur = candidates[currentIdx];
  if (!cur || candidates.length <= 1) return null;

  const bpsOf = (c: PlayCandidate, idx: number): number => {
    const live = liveSpeeds[c.lineId];
    if (live && live !== 'pending') return live.ok ? live.bytesPerSec : 0;
    const saved = savedSpeeds[speedKey(c.sourceId, usesProxy(idx))];
    return saved?.bps ?? 0;
  };

  const curBps = bpsOf(cur, currentIdx);
  const minTarget = curBps > 0 ? curBps * 1.5 : 400_000;
  let best: FasterCandidate | null = null;

  for (let i = 0; i < candidates.length; i++) {
    if (i === currentIdx) continue;
    const c = candidates[i]!;
    if (c.health === 'down' || c.demoted) continue;
    const bps = bpsOf(c, i);
    if (bps >= minTarget && (!best || bps > best.bytesPerSec)) {
      best = { index: i, candidate: c, bytesPerSec: bps };
    }
  }
  return best;
}
