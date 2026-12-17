import type { Db } from './client.ts';
import { categories } from './schema.ts';

export const DEFAULT_CATEGORIES = [
  { slug: 'tv', name: '电视剧', sort: 1 },
  { slug: 'movie', name: '电影', sort: 2 },
  { slug: 'variety', name: '综艺', sort: 3 },
  { slug: 'anime', name: '动漫', sort: 4 },
  { slug: 'documentary', name: '纪录片', sort: 5 },
] as const;

export type CategorySlug = (typeof DEFAULT_CATEGORIES)[number]['slug'];

/** 确保五个基础分类存在（幂等） */
export async function seed(db: Db) {
  await db
    .insert(categories)
    .values([...DEFAULT_CATEGORIES])
    .onConflictDoNothing({ target: categories.slug });
}
