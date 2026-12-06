import type { VideoCard } from '@vodhub/shared';
import { type SQL, sql } from 'drizzle-orm';
import { categories, sources, videoSources, videos } from '../db/schema.ts';

/** 目录服务需要的用户信息 */
export interface UserLookup {
  /** 生效的时区（下一集播出日期按它算“今天”） */
  timezone(userKey: string): Promise<string>;
  /** 隐藏的分类 slug */
  hiddenCategories(userKey: string): Promise<string[]>;
}

/** 排除隐藏分类的条件（没有分类的影片不受影响） */
export const notHidden = (hidden: string[]): SQL | undefined =>
  hidden.length
    ? sql`(${videos.categoryId} is null or ${videos.categoryId} not in (select id from ${categories} where slug in (${sql.join(
        hidden.map((h) => sql`${h}`),
        sql`, `,
      )})))`
    : undefined;

/**
 * 海报走本站图片代理（/api/img/poster/:id）：防盗链、失效时回退 TMDB 海报、缓存成 WebP。
 * v 参数是原图地址的短哈希，原图换了地址浏览器缓存自然失效。
 */
export const posterUrl = sql<string | null>`case when coalesce(${videos.poster}, ${videos.tmdbPoster}) is null then null
  else '/api/img/poster/' || ${videos.id} || '?v=' || substr(md5(coalesce(${videos.poster}, '') || '|' || coalesce(${videos.tmdbPoster}, '')), 1, 8) end`;

export const backdropUrl = sql<string | null>`case when ${videos.backdrop} is null then null
  else '/api/img/backdrop/' || ${videos.id} || '?v=' || substr(md5(${videos.backdrop}), 1, 8) end`;

export const cardColumns = {
  id: videos.id,
  title: videos.title,
  poster: posterUrl,
  year: videos.year,
  area: videos.area,
  remarks: videos.remarks,
  isFinished: videos.isFinished,
  latestEp: videos.latestEp,
  totalEps: videos.totalEps,
  categoryId: videos.categoryId,
  updatedAt: videos.updatedAt,
  rating: videos.rating,
};

const HTML_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  quot: '"',
  apos: "'",
  '#39': "'",
  lt: '<',
  gt: '>',
  amp: '&',
};

/** 剥离资源站简介中的 HTML 标签与常见实体，返回干净纯文本；空串返回 null */
export function stripOverviewHtml(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = raw
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?(?:p|div|li|tr|h[1-6])\b[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(nbsp|quot|apos|#39|lt|gt|amp);/gi, (_, key: string) => HTML_ENTITIES[key.toLowerCase()] ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return text || null;
}

export type CardRow = Omit<VideoCard, 'updatedAt'> & { updatedAt: Date };

export const toCard = (r: CardRow): VideoCard => ({ ...r, updatedAt: r.updatedAt.toISOString() });

/** 只展示至少有一个启用中采集源的影片 */
export const hasEnabledSource = sql`exists (select 1 from ${videoSources} vs join ${sources} s on s.id = vs.source_id where vs.video_id = ${videos.id} and s.enabled)`;
