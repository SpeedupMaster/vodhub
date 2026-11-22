import { chineseToInt } from './episode.ts';

/**
 * 会被去掉的版本后缀：它们描述的是同一部作品的不同片源，而不是不同作品。
 * 注意不去掉“第二季”“剧场版”，那是不同作品。
 */
const VERSION_SUFFIX =
  /[\s\-_·]*[[【(（]?\s*(国语版?|粤语版?|国粤双语|普通话版?|TV版|电视剧版|未删减版?|完整版|加长版|导演剪辑版|DVD版?|蓝光版?|高清版?|超清|HD|TC|TS|抢先版|中字|完结|已完结|全集)\s*[\]】)）]?$/i;

/** 去掉版本后缀（可能连续多个），保留展示用的原始写法 */
export function stripVersionSuffix(title: string): string {
  let t = title.trim();
  for (let i = 0; i < 5; i++) {
    const next = t.replace(VERSION_SUFFIX, '').trim();
    if (next === t || next === '') break;
    t = next;
  }
  return t;
}

/**
 * 规范化片名，用于判断“是不是同一部”：
 * 全角转半角、小写、去版本后缀、季数中文转数字、去空白和标点。
 *   “雾港来信 [TV版]” → “雾港来信”
 *   “山海旧事 第二季” → “山海旧事第2季”
 */
export function normalizeTitle(title: string): string {
  let t = title.normalize('NFKC').toLowerCase();
  t = stripVersionSuffix(t);
  t = t.replace(/第([零〇一二两三四五六七八九十百]+)([季部])/g, (_, n: string, unit: string) => {
    const v = chineseToInt(n);
    return v == null ? `第${n}${unit}` : `第${v}${unit}`;
  });
  t = t.replace(/[\s\p{P}\p{S}]/gu, '');
  return t;
}

/** 转义 LIKE / ILIKE 模式里的特殊字符 */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}
