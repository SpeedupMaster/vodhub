import {
  type EpisodeRef,
  type PlayCandidate,
  SPEED_MIN_GOOD,
  SPEED_TTL_MS,
  type SpeedBook,
  speedKey,
  type VideoDetail,
} from '@vodhub/shared';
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

/** 单次极慢阈值（约 1 Mbps）：低于该值无需等第二片即可判定线路偏慢 */
const VERY_SLOW_BPS = 128 * 1024;
/** 自动切线所需的最小绝对速度增幅（避免 200 KB/s → 280 KB/s 这种无感切换） */
const AUTO_SWITCH_MIN_GAIN_BPS = 150 * 1024;

/** 评估播放分片实时速度：连续 2 片 < 256 KB/s 或单片 < 128 KB/s 判定偏慢，正常分片重置计数 */
export function evaluateSlowSample(prevStreak: number, bps: number): { streak: number; slow: boolean } {
  if (!Number.isFinite(bps) || bps <= 0) return { streak: prevStreak, slow: false };
  if (bps < VERY_SLOW_BPS) return { streak: prevStreak + 1, slow: true };
  if (bps < SPEED_MIN_GOOD) {
    const streak = prevStreak + 1;
    return { streak, slow: streak >= 2 };
  }
  return { streak: 0, slow: false };
}

export interface ProbeTarget {
  index: number;
  candidate: PlayCandidate;
  untested: boolean;
}

/** 选出需要后台轻测速的备用线路：排除当前线与故障/降级线，优先未测速或记录已过期的线路 */
export function pickProbeCandidates(
  candidates: PlayCandidate[],
  currentIdx: number,
  savedSpeeds: SpeedBook,
  usesProxy: (index: number) => boolean,
  now: number,
  limit = 3,
): ProbeTarget[] {
  const list: ProbeTarget[] = [];
  for (let i = 0; i < candidates.length; i++) {
    if (i === currentIdx) continue;
    const c = candidates[i]!;
    if (c.health === 'down' || c.demoted) continue;
    const rec = savedSpeeds[speedKey(c.sourceId, usesProxy(i))];
    const untested = !rec || now - rec.at >= SPEED_TTL_MS || rec.bps <= 0;
    list.push({ index: i, candidate: c, untested });
  }
  list.sort((a, b) => Number(b.untested) - Number(a.untested));
  return list.slice(0, limit);
}

/** 从后台轻测速结果中选出明显更快的线路（≥ 256 KB/s、≥ 当前 1.5 倍且至少快 150 KB/s） */
export function shouldAutoSwitchToProbed(
  currentBps: number,
  probed: { index: number; candidate: PlayCandidate; result: SpeedResult }[],
): FasterCandidate | null {
  const minRatioTarget = currentBps > 0 ? currentBps * 1.5 : SPEED_MIN_GOOD;
  const minAbsTarget = currentBps > 0 ? currentBps + AUTO_SWITCH_MIN_GAIN_BPS : SPEED_MIN_GOOD;
  const threshold = Math.max(SPEED_MIN_GOOD, minRatioTarget, minAbsTarget);
  let best: FasterCandidate | null = null;
  for (const item of probed) {
    if (!item.result.ok) continue;
    const bps = item.result.bytesPerSec;
    if (bps >= threshold && (!best || bps > best.bytesPerSec)) {
      best = { index: item.index, candidate: item.candidate, bytesPerSec: bps };
    }
  }
  return best;
}
