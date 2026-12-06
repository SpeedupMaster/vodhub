import type { UpNextItem, VideoCard } from '@vodhub/shared';
import { fmtClock } from './clock.ts';

export interface UpNextViewModel {
  item: UpNextItem;
  fresh: boolean;
  inProgress: boolean;
  kicker: string;
  cornerTag: string;
  cardSub: string;
  metaParts: string[];
  ratingLabel: string | null;
  progressLabel: string;
  pct: number;
  ctaLabel: string;
  playTo: string;
  detailTo: string;
  hasBackdrop: boolean;
  overview: string | null;
}

export interface RailPageResult<T> {
  items: T[];
  page: number;
  totalPages: number;
  hasPrev: boolean;
  hasNext: boolean;
}

/** 格式化 TMDB 评分（0–10），无有效评分时返回 null */
export function formatRating(rating: number | null | undefined): string | null {
  if (typeof rating !== 'number' || !Number.isFinite(rating) || rating <= 0) return null;
  return rating.toFixed(1);
}

/** 影片集数/完结状态文案 */
export function videoStatusText(v: VideoCard, compact = false): string {
  if (!v.isFinished && v.latestEp && v.latestEp > 1) {
    return compact ? `更新至${v.latestEp}集` : `更新至第 ${v.latestEp} 集`;
  }
  if (v.isFinished && v.totalEps && v.totalEps > 1) {
    return compact ? `全${v.totalEps}集` : `全 ${v.totalEps} 集`;
  }
  return v.remarks ?? '';
}

/** 与服务端一致：看了九成以上或只剩 2 分钟内算看完 */
export function isUpNextInProgress(i: UpNextItem): boolean {
  const h = i.history;
  if (!h || h.durationSec <= 0 || h.positionSec <= 0) return false;
  return h.positionSec / h.durationSec < 0.9 && h.durationSec - h.positionSec > 120;
}

/** 剩余观看时长短标签（用于电影/剧集卡片角标） */
export function formatRemainingLabel(positionSec: number, durationSec: number): string | null {
  if (durationSec <= 0 || positionSec < 0) return null;
  const remain = durationSec - positionSec;
  if (remain <= 0) return null;
  const mins = Math.max(1, Math.round(remain / 60));
  return `剩 ${mins} 分钟`;
}

function parseEpNum(epKey: string | null | undefined): number | null {
  if (!epKey) return null;
  const m = /^n(\d+)$/i.exec(epKey.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function buildUpNextView(item: UpNextItem, catName: Map<number, string>): UpNextViewModel {
  const going = isUpNextInProgress(item);
  const h = item.history;
  const latest = item.video.latestEp ?? 0;
  const fresh = item.freshEps > 0 || (!going && item.newEps > 0);

  let cornerTag: string;
  if (item.freshEps > 0) {
    cornerTag = `新出 ${item.freshEps} 集`;
  } else if (going && h) {
    cornerTag = formatRemainingLabel(h.positionSec, h.durationSec) ?? `看到 ${fmtClock(h.positionSec)}`;
  } else if (item.newEps > 0) {
    cornerTag = `${item.newEps} 集没看`;
  } else {
    cornerTag = '下一集已更新';
  }

  let kicker: string;
  if (item.following) {
    kicker = item.freshEps > 0 ? `追剧更新 · 新出 ${item.freshEps} 集` : `在追 · ${item.newEps} 集没看`;
  } else {
    kicker = going ? '没看完' : '下一集已更新';
  }

  let progressLabel: string;
  let pctRatio: number;
  if (going && h) {
    progressLabel = `${h.epLabel} 看到 ${fmtClock(h.positionSec)} / ${fmtClock(h.durationSec)}`;
    pctRatio = h.positionSec / h.durationSec;
  } else if (item.following && !h) {
    progressLabel = latest ? `追了还没开始看 · 已更新 ${latest} 集` : '追了还没开始看';
    pctRatio = 0;
  } else if (item.following && latest) {
    const seen = Math.max(0, latest - item.newEps);
    progressLabel = `已看 ${seen} 集 · 还有 ${item.newEps} 集没看`;
    pctRatio = seen / latest;
  } else {
    progressLabel = h ? `${h.epLabel} 已看完` : '';
    const watchedEp =
      parseEpNum(h?.epKey) ?? (parseEpNum(item.cta.epKey) != null ? parseEpNum(item.cta.epKey)! - 1 : null);
    pctRatio = watchedEp != null && latest > 0 ? Math.min(1, watchedEp / latest) : 0;
  }

  const pct = Math.max(0, Math.min(100, Math.round(pctRatio * 100)));
  const ctaLabel = going && h ? `从 ${fmtClock(h.positionSec)} 接着看` : item.cta.label;
  const playTo = `/play/${item.video.id}${item.cta.epKey ? `?ep=${encodeURIComponent(item.cta.epKey)}` : ''}`;
  const detailTo = `/v/${item.video.id}`;
  const status = videoStatusText(item.video);

  const metaParts = [
    item.video.year ? String(item.video.year) : null,
    item.video.area,
    item.video.categoryId != null ? (catName.get(item.video.categoryId) ?? null) : null,
    status || null,
  ].filter((x): x is string => Boolean(x));

  let cardSub: string;
  if (going && h) {
    cardSub =
      status && item.video.latestEp && item.video.latestEp > 1
        ? `看到 ${fmtClock(h.positionSec)} · ${status}`
        : `看到 ${fmtClock(h.positionSec)} / ${fmtClock(h.durationSec)}`;
  } else if (item.following && latest) {
    const seen = Math.max(0, latest - item.newEps);
    cardSub = `${item.cta.label} · 已看 ${seen}/${latest}`;
  } else {
    cardSub = item.cta.label;
  }

  return {
    item,
    fresh,
    inProgress: going,
    kicker,
    cornerTag,
    cardSub,
    metaParts,
    ratingLabel: formatRating(item.video.rating),
    progressLabel,
    pct,
    ctaLabel,
    playTo,
    detailTo,
    hasBackdrop: Boolean(item.backdrop),
    overview: item.overview?.trim() || null,
  };
}

/** 影院横轨原地分页切片（自动钳位页码，避免列表收缩越界） */
export function sliceRailPage<T>(items: readonly T[], rawPage: number, rawPageSize: number): RailPageResult<T> {
  const pageSize = Math.max(1, Math.floor(rawPageSize));
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const page = Math.max(0, Math.min(totalPages - 1, Math.floor(rawPage)));
  const start = page * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    page,
    totalPages,
    hasPrev: page > 0,
    hasNext: page < totalPages - 1,
  };
}

/** 过滤非空分类横轨；若 activeCatId 为 null 或找不到，返回全部非空分类 */
export function filterLatestBlocks<
  T extends { category: { id: number }; items: readonly unknown[]; todayCount: number },
>(blocks: readonly T[], activeCatId: number | null): T[] {
  const nonEmpty = blocks.filter((b) => b.items.length > 0);
  if (activeCatId == null) return nonEmpty;
  const matched = nonEmpty.filter((b) => b.category.id === activeCatId);
  return matched.length ? matched : nonEmpty;
}

export function sumTodayCount(blocks: readonly { todayCount: number }[]): number {
  return blocks.reduce((acc, b) => acc + Math.max(0, b.todayCount), 0);
}

/** 为本站图片代理地址指定输出宽度（仅作用于 /api/img/ 路径，自动覆盖旧 w 参数） */
export function withImgWidth(url: string | null | undefined, width: number): string | null {
  if (!url) return null;
  if (!url.startsWith('/api/img/')) return url;
  const w = Math.max(1, Math.round(width));
  if (/([?&])w=\d+/.test(url)) return url.replace(/([?&])w=\d+/, `$1w=${w}`);
  return `${url}${url.includes('?') ? '&' : '?'}w=${w}`;
}
