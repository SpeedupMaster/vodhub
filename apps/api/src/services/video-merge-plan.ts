import { type MergeFieldOrigin, type MergePreview, normalizeTitle, stripVersionSuffix } from '@vodhub/shared';
import { titlePinyin } from '../collector/pinyin.ts';
import type { videos } from '../db/schema.ts';

export type MergeableVideo = Pick<
  typeof videos.$inferSelect,
  | 'id'
  | 'title'
  | 'aliases'
  | 'year'
  | 'area'
  | 'lang'
  | 'categoryId'
  | 'genres'
  | 'director'
  | 'actors'
  | 'description'
  | 'poster'
  | 'remarks'
  | 'isFinished'
  | 'totalEps'
  | 'latestEp'
  | 'doubanId'
  | 'tmdbStatus'
  | 'tmdbId'
  | 'tmdbType'
  | 'tmdbSeason'
  | 'tmdbTitle'
  | 'tmdbSyncedAt'
  | 'rating'
  | 'tmdbPoster'
  | 'backdrop'
  | 'tmdbOverview'
  | 'tmdbCast'
  | 'airDates'
>;

export interface MergePlanContext {
  slugById: Map<number, string>;
  nameById: Map<number, string>;
  targetWeight: number;
  fromWeight: number;
  /** 若调用方已知合并后的真实最大集数可传入，否则取两方 latestEp 较大值 */
  maxLatestEp?: number | null;
}

export interface MergePlanResult {
  patch: Partial<typeof videos.$inferInsert>;
  preview: MergePreview;
}

const PLACEHOLDER_RE = /^(暂无|未知|内详|不详|其他|其它|无|佚名|群星|n\/a|none|unknown|null|-+|—+|\/+)$/i;
const DELIM_RE = /[,，/／、|｜;；]+/;
const SPACE_PEOPLE_SPLIT_RE = /\s{2,}|(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu;
const MOVIE_REMARK_RE =
  /(?:^|[\s/·-])(hd|bd|4k|1080p|720p|2160p|tc|ts|正片|超清|高清|蓝光|抢先|枪版|国语中字|中字|未删减)(?:$|[\s/·-])/i;
const SERIES_REMARK_RE = /(第\s*\d+\s*[集话期]|全\s*\d+\s*[集话期]|更新至\s*\d+)/i;
const SEASON_ONE_NORM_RE = /(?:第1[季部]|season1)$/i;
const MEDIUM_SUFFIX_NORM_RE = /(?:动态漫画|动态漫|动画版|动漫版)$/;

const isTmdbMatched = (v: Pick<MergeableVideo, 'tmdbStatus' | 'tmdbId'>) =>
  (v.tmdbStatus === 'matched' || v.tmdbStatus === 'manual') && v.tmdbId != null;

function splitMetaTokens(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const chunk of raw.split(DELIM_RE)) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    for (const part of trimmed.split(SPACE_PEOPLE_SPLIT_RE)) {
      const cleaned = cleanMetaValue(part);
      if (cleaned) out.push(cleaned);
    }
  }
  return out;
}

/** 清洗元数据字符串：剔除空白与常见占位词 */
export function cleanMetaValue(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || PLACEHOLDER_RE.test(trimmed)) return null;
  return trimmed;
}

/** 校验豆瓣 ID（至少 5 位纯数字） */
export function cleanDoubanId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return /^\d{5,}$/.test(trimmed) ? trimmed : null;
}

/** 从导演/主演字符串中提取有效去重人名集合（供评分与跨分类冲突检测共用） */
export function extractPeopleSet(raw: string | null | undefined): Set<string> {
  const out = new Set<string>();
  for (const cleaned of splitMetaTokens(raw)) {
    if ([...cleaned].length <= 1) continue;
    out.add(cleaned);
  }
  return out;
}

/** 拆离片名末尾紧贴的 4 位年份尾巴（保留破折号/冒号连接的合法年份如 "苗寨秘事—1935" 与纯年份 "2012"） */
export function splitTrailingYear(raw: string): { base: string; year: number | null } {
  const noVer = stripVersionSuffix(raw).trim();
  const m = /^(.+?)\s*((?:19|20)\d{2})$/.exec(noVer);
  if (m && m[1] && m[2]) {
    const prefix = m[1].trim();
    if ([...prefix].length >= 2 && !/[—\-:：·•]$/.test(prefix)) {
      return { base: prefix, year: Number(m[2]) };
    }
  }
  return { base: noVer, year: null };
}

/** 仅用于片名清洁度比对：剥离版本后缀以及紧贴末尾（非破折号/冒号连接）的 4 位年份尾巴 */
function stripTitleClutter(raw: string): string {
  return splitTrailingYear(raw).base;
}

/** 去掉规范化片名末尾隐式第 1 季标记（不影响第 2 季及以上） */
export function stripSeasonOneNorm(norm: string): string {
  const stripped = norm.replace(SEASON_ONE_NORM_RE, '');
  return [...stripped].length >= 2 ? stripped : norm;
}

/** 去掉规范化片名末尾动漫形态后缀（如 动态漫 / 动画版） */
export function stripMediumSuffixNorm(norm: string): string {
  const stripped = norm.replace(MEDIUM_SUFFIX_NORM_RE, '');
  return [...stripped].length >= 2 ? stripped : norm;
}

/** 两部作品是否同为长篇且集数高度一致（如 54 vs 54、384 vs 384，容忍 5% 或 2 集以内偏差） */
export function hasMatchingHighEpisodes(epA: number | null | undefined, epB: number | null | undefined): boolean {
  if (epA == null || epB == null) return false;
  const minEp = Math.min(epA, epB);
  const maxEp = Math.max(epA, epB);
  if (minEp < 20) return false;
  return maxEp - minEp <= Math.max(2, Math.round(maxEp * 0.05));
}

export function pickBestTitle(
  target: Pick<MergeableVideo, 'title' | 'tmdbStatus' | 'tmdbId' | 'tmdbTitle'>,
  from: Pick<MergeableVideo, 'title' | 'tmdbStatus' | 'tmdbId' | 'tmdbTitle'>,
): { title: string; from: MergeFieldOrigin } {
  const tTitle = target.title.trim();
  const fTitle = from.title.trim();
  if (tTitle === fTitle) return { title: tTitle, from: 'same' };

  const tMatched = isTmdbMatched(target);
  const fMatched = isTmdbMatched(from);
  if (tMatched && !fMatched) return { title: cleanMetaValue(target.tmdbTitle) ?? tTitle, from: 'target' };
  if (fMatched && !tMatched) return { title: cleanMetaValue(from.tmdbTitle) ?? fTitle, from: 'video' };

  const tClean = stripTitleClutter(tTitle);
  const fClean = stripTitleClutter(fTitle);
  const tNormClean = normalizeTitle(tClean);
  const fNormClean = normalizeTitle(fClean);
  if (tNormClean && tNormClean === fNormClean) {
    const tDirty = tTitle !== tClean;
    const fDirty = fTitle !== fClean;
    if (tDirty && !fDirty) return { title: fTitle, from: 'video' };
    if (!tDirty && fDirty) return { title: tTitle, from: 'target' };
    if (fTitle.length < tTitle.length) return { title: fTitle, from: 'video' };
  }

  return { title: tTitle, from: 'target' };
}

export function pickBestCategory(input: {
  targetCatId: number | null;
  fromCatId: number | null;
  targetTmdbType: 'tv' | 'movie' | null;
  fromTmdbType: 'tv' | 'movie' | null;
  maxLatestEp: number | null;
  targetRemarks: string | null;
  fromRemarks: string | null;
  targetWeight: number;
  fromWeight: number;
  slugById: Map<number, string>;
}): { categoryId: number | null; from: MergeFieldOrigin } {
  const {
    targetCatId,
    fromCatId,
    targetTmdbType,
    fromTmdbType,
    maxLatestEp,
    targetRemarks,
    fromRemarks,
    targetWeight,
    fromWeight,
    slugById,
  } = input;
  if (targetCatId === fromCatId) return { categoryId: targetCatId, from: 'same' };
  if (targetCatId == null && fromCatId != null) return { categoryId: fromCatId, from: 'video' };
  if (fromCatId == null || targetCatId == null) return { categoryId: targetCatId, from: 'target' };

  const tSlug = slugById.get(targetCatId) ?? '';
  const fSlug = slugById.get(fromCatId) ?? '';

  // 1. TMDB 明确类型优先
  const tmdbType = targetTmdbType ?? fromTmdbType;
  if (tmdbType === 'movie') {
    if (tSlug === 'movie') return { categoryId: targetCatId, from: 'target' };
    if (fSlug === 'movie') return { categoryId: fromCatId, from: 'video' };
  } else if (tmdbType === 'tv') {
    if (tSlug !== 'movie' && fSlug === 'movie') return { categoryId: targetCatId, from: 'target' };
    if (fSlug !== 'movie' && tSlug === 'movie') return { categoryId: fromCatId, from: 'video' };
  }

  // 2. 合并后集数与备注特征
  if (tSlug === 'movie' || fSlug === 'movie') {
    const eps = maxLatestEp ?? 0;
    if (eps > 1) {
      return tSlug === 'movie' ? { categoryId: fromCatId, from: 'video' } : { categoryId: targetCatId, from: 'target' };
    }
    const remarksAll = `${targetRemarks ?? ''} ${fromRemarks ?? ''}`.trim();
    if (remarksAll && MOVIE_REMARK_RE.test(remarksAll) && !SERIES_REMARK_RE.test(remarksAll)) {
      return tSlug === 'movie' ? { categoryId: targetCatId, from: 'target' } : { categoryId: fromCatId, from: 'video' };
    }
  }

  // 3. 源权重兜底，权重相同时保留 target
  if (fromWeight > targetWeight) return { categoryId: fromCatId, from: 'video' };
  return { categoryId: targetCatId, from: 'target' };
}

export function mergeDelimitedList(
  targetRaw: string | null | undefined,
  fromRaw: string | null | undefined,
  cap: number,
): { value: string | null; from: MergeFieldOrigin } {
  const parse = (raw: string | null | undefined) => {
    const items: string[] = [];
    const seen = new Set<string>();
    for (const clean of splitMetaTokens(raw)) {
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(clean);
    }
    return items;
  };

  const tList = parse(targetRaw);
  const fList = parse(fromRaw);
  if (tList.length === 0 && fList.length === 0) return { value: null, from: 'same' };
  if (tList.length === 0) return { value: fList.slice(0, cap).join(','), from: 'video' };
  if (fList.length === 0) return { value: tList.slice(0, cap).join(','), from: 'target' };

  const seen = new Set(tList.map((x) => x.toLowerCase()));
  const extras = fList.filter((x) => !seen.has(x.toLowerCase()));
  if (extras.length === 0) {
    const same = tList.length === fList.length;
    return { value: tList.slice(0, cap).join(','), from: same ? 'same' : 'target' };
  }
  const merged = [...tList, ...extras].slice(0, cap);
  return { value: merged.join(','), from: 'merged' };
}

function plainTextLen(raw: string | null): number {
  if (!raw) return 0;
  return raw.replace(/<[^>]*>/g, '').replace(/\s+/g, '').length;
}

export function planMergedMetadata(
  target: MergeableVideo,
  from: MergeableVideo,
  ctx: MergePlanContext,
): MergePlanResult {
  const titlePick = pickBestTitle(target, from);
  const maxLatestEp =
    ctx.maxLatestEp !== undefined
      ? ctx.maxLatestEp
      : target.latestEp == null && from.latestEp == null
        ? null
        : Math.max(target.latestEp ?? 0, from.latestEp ?? 0);

  const catPick = pickBestCategory({
    targetCatId: target.categoryId,
    fromCatId: from.categoryId,
    targetTmdbType: isTmdbMatched(target) ? target.tmdbType : null,
    fromTmdbType: isTmdbMatched(from) ? from.tmdbType : null,
    maxLatestEp,
    targetRemarks: target.remarks,
    fromRemarks: from.remarks,
    targetWeight: ctx.targetWeight,
    fromWeight: ctx.fromWeight,
    slugById: ctx.slugById,
  });

  // 年份
  let year = target.year;
  let yearFrom: MergeFieldOrigin = 'same';
  if (target.year === from.year) {
    yearFrom = 'same';
  } else if (target.year == null && from.year != null) {
    year = from.year;
    yearFrom = 'video';
  } else if (from.year == null) {
    year = target.year;
    yearFrom = 'target';
  } else if (isTmdbMatched(from) && !isTmdbMatched(target)) {
    year = from.year;
    yearFrom = 'video';
  } else if (!isTmdbMatched(target) && ctx.fromWeight > ctx.targetWeight) {
    year = from.year;
    yearFrom = 'video';
  } else {
    year = target.year;
    yearFrom = 'target';
  }

  // 地区 & 语言
  const tArea = cleanMetaValue(target.area);
  const fArea = cleanMetaValue(from.area);
  let area = tArea;
  let areaFrom: MergeFieldOrigin = 'same';
  if (tArea === fArea) {
    areaFrom = 'same';
  } else if (!tArea && fArea) {
    area = fArea;
    areaFrom = 'video';
  } else if (!fArea || !tArea) {
    area = tArea;
    areaFrom = 'target';
  } else if (fArea.split(',').length > tArea.split(',').length) {
    area = fArea;
    areaFrom = 'video';
  } else {
    area = tArea;
    areaFrom = 'target';
  }

  const lang = cleanMetaValue(target.lang) ?? cleanMetaValue(from.lang);
  const directorPick = mergeDelimitedList(target.director, from.director, 6);
  const actorsPick = mergeDelimitedList(target.actors, from.actors, 24);
  const genresPick = mergeDelimitedList(target.genres, from.genres, 8);

  // 豆瓣 ID
  const tDouban = cleanDoubanId(target.doubanId);
  const fDouban = cleanDoubanId(from.doubanId);
  let doubanId = tDouban;
  let doubanFrom: MergeFieldOrigin = 'same';
  if (tDouban === fDouban) {
    doubanFrom = 'same';
  } else if (!tDouban && fDouban) {
    doubanId = fDouban;
    doubanFrom = 'video';
  } else {
    doubanId = tDouban;
    doubanFrom = 'target';
  }

  // 简介 & 海报
  const tDesc = cleanMetaValue(target.description);
  const fDesc = cleanMetaValue(from.description);
  const description = !tDesc ? fDesc : !fDesc ? tDesc : plainTextLen(fDesc) > plainTextLen(tDesc) ? fDesc : tDesc;
  const poster = cleanMetaValue(target.poster) ?? cleanMetaValue(from.poster);

  // 集数 / 完结 / 备注
  const totalEps =
    target.totalEps == null && from.totalEps == null ? null : Math.max(target.totalEps ?? 0, from.totalEps ?? 0);
  const targetHasMoreEps = (target.latestEp ?? 0) > (from.latestEp ?? 0);
  const fromHasMoreEps = (from.latestEp ?? 0) > (target.latestEp ?? 0);
  const remarks = fromHasMoreEps
    ? (cleanMetaValue(from.remarks) ?? cleanMetaValue(target.remarks))
    : (cleanMetaValue(target.remarks) ?? cleanMetaValue(from.remarks));
  const isFinished = fromHasMoreEps
    ? from.isFinished
    : targetHasMoreEps
      ? target.isFinished
      : target.isFinished || from.isFinished;

  // 别名与拼音
  const aliases = [
    ...new Set(
      [...target.aliases, ...from.aliases, target.title, from.title]
        .map((a) => a?.trim())
        .filter((a): a is string => Boolean(a) && a !== titlePick.title),
    ),
  ];

  const patch: Partial<typeof videos.$inferInsert> = {
    title: titlePick.title,
    aliases,
    year,
    area,
    lang,
    categoryId: catPick.categoryId,
    genres: genresPick.value,
    director: directorPick.value,
    actors: actorsPick.value,
    description,
    poster,
    doubanId,
    totalEps,
    remarks,
    isFinished,
  };

  if (titlePick.title !== target.title) {
    const py = titlePinyin(titlePick.title);
    patch.titleNorm = normalizeTitle(titlePick.title);
    patch.titlePinyin = py.full;
    patch.titleInitials = py.initials;
  }

  // TMDB 原子整组迁移（绝不拆散混拼）
  if (!isTmdbMatched(target) && isTmdbMatched(from)) {
    patch.tmdbStatus = from.tmdbStatus;
    patch.tmdbId = from.tmdbId;
    patch.tmdbType = from.tmdbType;
    patch.tmdbSeason = from.tmdbSeason;
    patch.tmdbTitle = from.tmdbTitle;
    patch.tmdbSyncedAt = from.tmdbSyncedAt;
    patch.rating = from.rating;
    patch.tmdbPoster = from.tmdbPoster;
    patch.backdrop = from.backdrop;
    patch.tmdbOverview = from.tmdbOverview;
    patch.tmdbCast = from.tmdbCast;
    patch.airDates = from.airDates;
  }

  const latestEpFrom: MergeFieldOrigin =
    target.latestEp === from.latestEp ? 'same' : fromHasMoreEps ? 'video' : 'target';

  const preview: MergePreview = {
    title: titlePick.title,
    year,
    category: catPick.categoryId != null ? (ctx.nameById.get(catPick.categoryId) ?? null) : null,
    area,
    director: directorPick.value,
    actors: actorsPick.value,
    latestEp: maxLatestEp,
    totalEps,
    doubanId,
    fields: {
      title: titlePick.from,
      year: yearFrom,
      category: catPick.from,
      area: areaFrom,
      director: directorPick.from,
      actors: actorsPick.from,
      latestEp: latestEpFrom,
      doubanId: doubanFrom,
    },
  };

  return { patch, preview };
}

export function classifyMergeSafety(input: {
  score: number | null;
  reasons: string[];
  target: Pick<MergeableVideo, 'year' | 'tmdbStatus' | 'tmdbId' | 'doubanId'> &
    Partial<Pick<MergeableVideo, 'categoryId' | 'latestEp'>>;
  video: Pick<MergeableVideo, 'year' | 'tmdbStatus' | 'tmdbId' | 'doubanId'> &
    Partial<Pick<MergeableVideo, 'categoryId' | 'latestEp'>>;
}): { safe: boolean; cautionReasons: string[] } {
  const { score, reasons, target, video } = input;
  const cautionReasons: string[] = [];

  if (score == null) {
    cautionReasons.push('豆瓣 ID、TMDB 或季数已产生冲突');
    return { safe: false, cautionReasons };
  }

  const d1 = cleanDoubanId(target.doubanId);
  const d2 = cleanDoubanId(video.doubanId);
  if (d1 && d2 && d1 !== d2) cautionReasons.push('豆瓣 ID 不同');

  if (isTmdbMatched(target) && isTmdbMatched(video) && target.tmdbId !== video.tmdbId) {
    cautionReasons.push('已匹配不同 TMDB 条目');
  }
  if (reasons.some((r) => r.includes('疑似不同季'))) cautionReasons.push('疑似不同季');
  if (reasons.some((r) => r.includes('导演和主演都没有交集'))) cautionReasons.push('演职员无交集');

  const sameCategory = target.categoryId != null && video.categoryId != null && target.categoryId === video.categoryId;
  const crewOverlap = reasons.some((r) => r.startsWith('导演或主演有交集'));
  const highEpMatch = hasMatchingHighEpisodes(target.latestEp, video.latestEp);
  const mediumEpMatch =
    target.latestEp != null &&
    video.latestEp != null &&
    Math.min(target.latestEp, video.latestEp) >= 2 &&
    Math.abs(target.latestEp - video.latestEp) <=
      Math.max(2, Math.round(Math.max(target.latestEp, video.latestEp) * 0.05));

  const exactTitle = reasons.some(
    (r) =>
      r.includes('片名去后缀后一致') ||
      r.includes('片名去末尾年份后一致') ||
      r.includes('片名去第一季后一致') ||
      r.includes('片名拼音相同'),
  );
  const mediumVariantTitle = reasons.some((r) => r.includes('片名去形态后缀后一致'));
  const yearDiff = target.year != null && video.year != null ? Math.abs(target.year - video.year) : null;
  const yearDriftCorroborated =
    yearDiff != null &&
    yearDiff >= 2 &&
    yearDiff <= 5 &&
    sameCategory &&
    (exactTitle || mediumVariantTitle) &&
    (crewOverlap || highEpMatch);

  if (yearDiff != null && yearDiff >= 2 && !yearDriftCorroborated) {
    cautionReasons.push(`年份相差 ${yearDiff} 年`);
  }

  if (cautionReasons.length > 0) return { safe: false, cautionReasons };

  const sameDouban = score >= 1 || reasons.includes('豆瓣 ID 相同');
  const yearCompatible =
    target.year == null || video.year == null || target.year === video.year || (sameCategory && yearDiff === 1);

  if (
    sameDouban ||
    (exactTitle && (yearCompatible || yearDriftCorroborated)) ||
    (mediumVariantTitle &&
      sameCategory &&
      (yearCompatible || yearDriftCorroborated) &&
      (crewOverlap || mediumEpMatch)) ||
    (score >= 0.8 && crewOverlap)
  ) {
    return { safe: true, cautionReasons: [] };
  }

  cautionReasons.push('相似度或匹配条件需人工确认');
  return { safe: false, cautionReasons };
}
