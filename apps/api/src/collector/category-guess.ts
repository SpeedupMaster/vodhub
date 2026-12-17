import type { CategorySlug } from '../db/seed.ts';

/** 这些分类默认不采集（管理员仍可手动绑定） */
const BLOCKED = /伦理|福利|写真|里番|成人|午夜|激情|三级|街拍|美女|性感/;

/**
 * 根据资源站分类名猜测应绑定到哪个本站分类。
 * 只作为新分类的默认值，管理员可以在后台改。
 */
export function guessCategory(remoteName: string): CategorySlug | null {
  const n = remoteName.trim();
  if (!n || BLOCKED.test(n)) return null;
  if (/动漫|动画|番剧|国漫|日漫|美漫/.test(n)) return 'anime';
  if (/综艺|真人秀|晚会|脱口秀/.test(n)) return 'variety';
  if (/纪录|记录片|纪实/.test(n)) return 'documentary';
  if (/短剧|预告|资讯|体育|赛事|直播|音乐|MV/.test(n)) return null;
  // 先认电影：“喜剧片”“剧情片”名字里带“剧”，但它们是电影的子类
  if (/电影|片$|影片/.test(n)) return 'movie';
  if (/剧/.test(n)) return 'tv';
  return null;
}
