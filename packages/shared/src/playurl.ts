import { parseEpisodeNumber } from './episode.ts';

export interface ParsedEpisode {
  /** 在该线路内的顺序，从 0 开始 */
  sort: number;
  label: string;
  url: string;
  /** 解析出的集号；无法解析时为 null（例如电影“正片”） */
  epNo: number | null;
}

export interface ParsedLine {
  name: string;
  episodes: ParsedEpisode[];
  /** 是否是可以直接播放的 m3u8 线路（≥80% 的地址是 .m3u8，或线路名含 m3u8） */
  isHls: boolean;
}

export function isHlsUrl(url: string): boolean {
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.m3u8');
  } catch {
    return false;
  }
}

/**
 * 解析苹果 CMS 的 vod_play_from / vod_play_url。
 *   play_from: "线路A$$$线路B"
 *   play_url:  "第01集$https://a/1.m3u8#第02集$https://a/2.m3u8$$$第01集$https://b/1.m3u8"
 */
export function parsePlayData(playFrom: string, playUrl: string, separator = '$$$'): ParsedLine[] {
  const froms = (playFrom ?? '').split(separator);
  const groups = (playUrl ?? '').split(separator);

  const lines: ParsedLine[] = [];
  groups.forEach((group, i) => {
    const name = (froms[i] ?? '').trim() || `线路${i + 1}`;
    const items = group
      .split('#')
      .map((s) => s.trim())
      .filter(Boolean);

    const episodes: ParsedEpisode[] = [];
    for (const item of items) {
      const idx = item.indexOf('$');
      const rawLabel = idx === -1 ? '' : item.slice(0, idx).trim();
      const url = (idx === -1 ? item : item.slice(idx + 1)).trim();
      if (!/^https?:\/\//i.test(url)) continue;
      const sort = episodes.length;
      const label = rawLabel || `第${sort + 1}集`;
      episodes.push({ sort, label, url, epNo: parseEpisodeNumber(label) });
    }
    if (episodes.length === 0) return;

    const hls = episodes.filter((e) => isHlsUrl(e.url)).length;
    const isHls = /m3u8/i.test(name) || hls / episodes.length >= 0.8;
    lines.push({ name, episodes, isHls });
  });
  return lines;
}

/**
 * 跨线路识别“同一集”的键：能解析集号用 n{集号}，否则用 s{顺序}。
 * 播放时用它在不同线路之间找对应的那一集。
 */
export function episodeKey(ep: { epNo: number | null; sort: number }): string {
  return ep.epNo != null ? `n${ep.epNo}` : `s${ep.sort}`;
}
