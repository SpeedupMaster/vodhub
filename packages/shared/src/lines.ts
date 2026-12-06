/**
 * 线路的展示名。
 *
 * 同一部影片可能合并了同一个源的多个条目（“某剧国语”“某剧泰语”），
 * 资源站给的线路名（ikm3u8 之类）在这些条目之间是一样的，只显示“源名 · 线路名”就分不清。
 * 这里从各条目的原始片名里找出它们不同的部分当作版本标签，再按需补线路名或序号。
 */

const EDGE_PUNCT = /^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu;
const MAX_TAG = 12;

/**
 * 一组原始片名各自的版本标签：去掉影片名（或它们共同的开头）后剩下的部分。
 *   ["你却爱着一个他国语", "你却爱着一个他泰语"] → ["国语", "泰语"]
 *   ["某剧", "某剧 [TV版]"] → [null, "TV版"]
 * 片名只有一种时都返回 null（不需要区分）。base 是影片名：所有片名都以它开头时按它切，
 * 免得“X国语”“X国粤双语”的共同开头把“国”切掉。
 */
export function versionTags(titles: string[], base?: string): (string | null)[] {
  const norm = titles.map((t) => t.normalize('NFKC').trim());
  const distinct = [...new Set(norm)];
  if (distinct.length < 2) return titles.map(() => null);
  const b = base?.normalize('NFKC').trim();
  let pre: number;
  if (b && distinct.every((t) => t.startsWith(b))) {
    pre = [...b].length;
  } else {
    const chars = distinct.map((t) => [...t]);
    const shortest = Math.min(...chars.map((c) => c.length));
    pre = 0;
    while (pre < shortest && chars.every((c) => c[pre] === chars[0]![pre])) pre++;
  }
  if (pre === 0 && b) {
    // 合并了不同译名/别名（无共同开头）时，不能把完整片名当版本标签；
    // 只从以主片名开头的条目里提取尾部版本后缀（如“复仇公主斯嘉丽 粤语”→“粤语”）
    const baseLen = [...b].length;
    return norm.map((t) => {
      if (!t.startsWith(b)) return null;
      const mid = [...t].slice(baseLen).join('').replace(EDGE_PUNCT, '');
      return mid && [...mid].length <= MAX_TAG ? mid : null;
    });
  }
  return norm.map((t) => {
    const mid = [...t].slice(pre).join('').replace(EDGE_PUNCT, '');
    return mid && [...mid].length <= MAX_TAG ? mid : null;
  });
}

export interface LabelInput {
  id: number;
  sourceName: string;
  /** 资源站给的线路名 */
  name: string;
  version: string | null;
}

/**
 * 每条线路的展示名，同一部影片内互不相同：
 * “源名” → 有版本时“源名 · 版本” → 仍重复时补线路名，线路名也一样时补序号。
 */
export function lineLabels(lines: LabelInput[]): Map<number, string> {
  const base = (l: LabelInput) => (l.version ? `${l.sourceName} · ${l.version}` : l.sourceName);
  const groups = new Map<string, LabelInput[]>();
  for (const l of lines) {
    const key = base(l);
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }
  const out = new Map<number, string>();
  for (const [key, group] of groups) {
    if (group.length === 1) {
      out.set(group[0]!.id, key);
      continue;
    }
    const namesDistinct = new Set(group.map((l) => l.name)).size === group.length;
    group.forEach((l, i) => {
      out.set(l.id, namesDistinct ? `${key} · ${l.name}` : `${key} · ${i + 1}`);
    });
  }
  return out;
}
