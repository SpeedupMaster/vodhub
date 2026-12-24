/**
 * m3u8 解析、切片广告识别与改写。纯函数，前后端都能用。
 *
 * 资源站插广告的常见方式：在正片分片之间插入一小段其他目录 / 域名的分片，
 * 前后各用一个 #EXT-X-DISCONTINUITY 包起来。这里按 DISCONTINUITY 把分片切成若干段，
 * 对每一段按规则打分，超过阈值的段整体移除。
 */

export interface HlsSegment {
  /** 绝对地址 */
  uri: string;
  duration: number;
  /** EXTINF 逗号后的标题 */
  title: string;
  /** 紧挨在本分片前面的标签行（不含 EXTINF），其中的 URI 已转为绝对地址 */
  tags: string[];
  /** 本分片前有 #EXT-X-DISCONTINUITY */
  discontinuity: boolean;
  /** 对本分片生效的 #EXT-X-KEY 行（没有加密为 null） */
  key: string | null;
  /** 对本分片生效的 #EXT-X-MAP 行 */
  map: string | null;
}

export interface MediaPlaylist {
  kind: 'media';
  header: string[];
  segments: HlsSegment[];
  footer: string[];
}

export interface MasterVariant {
  uri: string;
  bandwidth: number;
  resolution: string | null;
}

export interface MasterPlaylist {
  kind: 'master';
  /** 原始行，URI 已转为绝对地址 */
  lines: string[];
  variants: MasterVariant[];
}

export type Playlist = MediaPlaylist | MasterPlaylist;

export class PlaylistError extends Error {}

const HEADER_TAGS = new Set([
  '#EXTM3U',
  '#EXT-X-VERSION',
  '#EXT-X-TARGETDURATION',
  '#EXT-X-MEDIA-SEQUENCE',
  '#EXT-X-DISCONTINUITY-SEQUENCE',
  '#EXT-X-PLAYLIST-TYPE',
  '#EXT-X-INDEPENDENT-SEGMENTS',
  '#EXT-X-ALLOW-CACHE',
  '#EXT-X-START',
  '#EXT-X-I-FRAMES-ONLY',
]);

const tagName = (line: string) => {
  const i = line.indexOf(':');
  return i === -1 ? line : line.slice(0, i);
};

export function resolveUri(uri: string, base: string): string {
  try {
    return new URL(uri, base).href;
  } catch {
    return uri;
  }
}

/** 把标签里的 URI="..." 换成 map 后的结果 */
export function mapTagUri(line: string, map: (uri: string) => string): string {
  return line.replace(/URI="([^"]*)"/, (_m, uri: string) => `URI="${map(uri)}"`);
}

export function parsePlaylist(text: string, baseUrl: string): Playlist {
  const lines = text
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines[0] !== '#EXTM3U') throw new PlaylistError('不是有效的 m3u8（缺少 #EXTM3U）');
  const abs = (u: string) => resolveUri(u, baseUrl);

  if (lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'))) {
    const out: string[] = [];
    const variants: MasterVariant[] = [];
    let pendingInf: string | null = null;
    for (const line of lines) {
      if (line.startsWith('#')) {
        out.push(line.includes('URI="') ? mapTagUri(line, abs) : line);
        if (line.startsWith('#EXT-X-STREAM-INF')) pendingInf = line;
        continue;
      }
      const uri = abs(line);
      out.push(uri);
      if (pendingInf) {
        variants.push({
          uri,
          bandwidth: Number(/[:,]BANDWIDTH=(\d+)/.exec(pendingInf)?.[1] ?? 0),
          resolution: /RESOLUTION=(\d+x\d+)/.exec(pendingInf)?.[1] ?? null,
        });
        pendingInf = null;
      }
    }
    return { kind: 'master', lines: out, variants };
  }

  const header: string[] = [];
  const segments: HlsSegment[] = [];
  const footer: string[] = [];
  let pending: string[] = [];
  let extinf: { duration: number; title: string } | null = null;
  let key: string | null = null;
  let map: string | null = null;
  let seenSegmentTag = false;

  for (const line of lines) {
    if (line.startsWith('#')) {
      const name = tagName(line);
      if (!seenSegmentTag && HEADER_TAGS.has(name)) {
        header.push(line);
        continue;
      }
      if (name === '#EXT-X-ENDLIST') {
        footer.push(line);
        continue;
      }
      if (!line.startsWith('#EXT')) continue; // 普通注释
      seenSegmentTag = true;
      if (name === '#EXTINF') {
        const body = line.slice('#EXTINF:'.length);
        const comma = body.indexOf(',');
        extinf = {
          duration: Number.parseFloat(comma === -1 ? body : body.slice(0, comma)) || 0,
          title: comma === -1 ? '' : body.slice(comma + 1),
        };
        continue;
      }
      const fixed = line.includes('URI="') ? mapTagUri(line, abs) : line;
      if (name === '#EXT-X-KEY') key = /METHOD=NONE/.test(fixed) ? null : fixed;
      if (name === '#EXT-X-MAP') map = fixed;
      pending.push(fixed);
      continue;
    }
    segments.push({
      uri: abs(line),
      duration: extinf?.duration ?? 0,
      title: extinf?.title ?? '',
      tags: pending,
      discontinuity: pending.some((t) => t === '#EXT-X-DISCONTINUITY'),
      key,
      map,
    });
    pending = [];
    extinf = null;
  }
  footer.unshift(...pending.filter((t) => t !== '#EXT-X-DISCONTINUITY'));
  if (segments.length === 0) throw new PlaylistError('m3u8 中没有分片');
  return { kind: 'media', header, segments, footer };
}

// ---------------------------------------------------------------- 广告识别

export type AdRuleKind = 'host' | 'path' | 'regex';

/** 后台配置的自定义规则（R7） */
export interface CustomAdRule {
  id: number;
  name: string;
  kind: AdRuleKind;
  pattern: string;
  points: number;
}

export interface AdFilterOptions {
  /** 段得分达到阈值即移除（首尾段非重复且超过 60 秒时受保护） */
  threshold?: number;
  /** 移除时长超过全片的这个比例时判定为异常，不过滤 */
  maxRemoveRatio?: number;
  rules?: CustomAdRule[];
}

export type BuiltinRuleId = 'R1' | 'R2' | 'R3' | 'R4' | 'R5' | 'R6';

export const BUILTIN_AD_RULES: { id: BuiltinRuleId; name: string; points: number; desc: string }[] = [
  { id: 'R1', name: '路径与正片不同', points: 40, desc: '段内分片的目录（数字归一后）都和正片主目录不同' },
  { id: 'R2', name: '域名与正片不同', points: 30, desc: '段内分片的域名都和正片主域名不同' },
  { id: 'R3', name: '插入段时长短', points: 20, desc: '非首尾段，总时长在 3–60 秒之间' },
  { id: 'R4', name: '前后正片序号连续', points: 30, desc: '这一段前后两个分片的文件序号相差 1，说明它是被插进去的' },
  { id: 'R5', name: '分片时长异常', points: 10, desc: '段内有分片时长和正片的常见时长不同' },
  { id: 'R6', name: '片内重复插入段', points: 40, desc: '段内分片地址在同集多个分段中重复出现' },
];

export interface AdRuleHit {
  rule: string;
  points: number;
  detail?: string;
}

export interface AdGroupReport {
  index: number;
  /** 本段第一个分片在原列表中的下标 */
  start: number;
  count: number;
  durationSec: number;
  dir: string;
  host: string;
  /** 第一个分片的地址，便于调试 */
  sample: string;
  edge: boolean;
  isMainDir: boolean;
  hits: AdRuleHit[];
  score: number;
  /** 要移除的分片下标（原列表中的下标） */
  removed: number[];
}

export interface AdReport {
  groups: AdGroupReport[];
  mainDir: string | null;
  mainHost: string | null;
  mainDuration: string | null;
  totalSec: number;
  removedSec: number;
  removedSegments: number;
  /** 有分片被移除的段数 */
  removedGroups: number;
  threshold: number;
  /** 异常时不过滤，说明原因 */
  skipped: string | null;
}

const DEFAULT_THRESHOLD = 60;
const DEFAULT_MAX_RATIO = 0.2;
/** 首尾段非重复时，超过该时长视为疑似片头/片尾/分卷而受保护 */
const EDGE_AD_MAX_SEC = 60;

/** 去掉查询参数和锚点，用于识别片内跨分段重复出现的广告分片 */
const stripQuery = (uri: string) => uri.split(/[?#]/)[0]!;

function parts(uri: string) {
  try {
    const u = new URL(uri);
    return { host: u.host, path: u.pathname };
  } catch {
    return { host: '', path: uri };
  }
}

/** 目录模板：去掉文件名，数字串统一成 #，这样 /20241101/x/0012/ 和 /20241101/x/0013/ 视为同一目录 */
export function dirTemplate(uri: string): string {
  const { path } = parts(uri);
  return path.slice(0, path.lastIndexOf('/') + 1).replace(/\d+/g, '#');
}

/** a 和 b 的路径只有一处数字不同且正好 +1，说明它们是相邻的正片分片 */
export function isSequential(a: string, b: string): boolean {
  const pa = parts(a);
  const pb = parts(b);
  if (pa.host !== pb.host) return false;
  const ta = pa.path.split(/(\d+)/);
  const tb = pb.path.split(/(\d+)/);
  if (ta.length !== tb.length) return false;
  let diffs = 0;
  for (let i = 0; i < ta.length; i++) {
    if (ta[i] === tb[i]) continue;
    if (i % 2 === 0) return false; // 非数字部分不同
    if (Number(tb[i]) - Number(ta[i]) !== 1) return false;
    diffs++;
  }
  return diffs === 1;
}

function weightedMode(items: { key: string; weight: number }[]) {
  const sums = new Map<string, number>();
  let total = 0;
  for (const { key, weight } of items) {
    sums.set(key, (sums.get(key) ?? 0) + weight);
    total += weight;
  }
  let best: string | null = null;
  let bestW = -1;
  for (const [k, w] of sums) if (w > bestW) [best, bestW] = [k, w];
  return { key: best, share: total > 0 ? bestW / total : 0 };
}

const MAX_REGEX_PATTERN_LEN = 300;
const MAX_REGEX_INPUT_LEN = 2048;
const MAX_REGEX_REPEAT = 100;
const MAX_REGEX_DEPTH = 10;
const REGEX_CACHE_MAX = 256;

interface RegexGroupFrame {
  hasQuantifier: boolean;
  hasAlternation: boolean;
  branches: string[];
  curBranchStart: number;
}

/**
 * 静态检测自定义正则是否存在灾难性回溯（ReDoS）风险：
 * - 限制长度 ≤ 300 且语法合法；
 * - 拒绝反向引用（\1..\9、\k<...>）、过深嵌套（> 10）与超大重复次数（> 100）；
 * - 拒绝嵌套量词（如 (a+)+、(.*)+、((a+)b)+、(a?)+）；
 * - 拒绝重复量词下可能重叠的分支（如 (a|a)+、(a|aa)+、(\w|\d)+）与连续/过多无界通配符。
 */
export function isSafeRegexPattern(pattern: string): boolean {
  if (!pattern || pattern.length > MAX_REGEX_PATTERN_LEN) return false;
  try {
    new RegExp(pattern, 'i');
  } catch {
    return false;
  }

  const stack: RegexGroupFrame[] = [];
  let inClass = false;
  let lastClosedGroup: RegexGroupFrame | null = null;
  let prevAtomWasDot = false;
  let prevWasUnboundedDot = false;
  let unboundedDotCount = 0;

  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i]!;
    if (ch === '\\') {
      if (i + 1 >= pattern.length) return false;
      const next = pattern[i + 1]!;
      if (!inClass) {
        if (next >= '1' && next <= '9') return false;
        if (next === 'k' && pattern[i + 2] === '<') return false;
      }
      lastClosedGroup = null;
      prevAtomWasDot = false;
      prevWasUnboundedDot = false;
      i += 2;
      continue;
    }

    if (inClass) {
      if (ch === ']') {
        inClass = false;
        lastClosedGroup = null;
        prevAtomWasDot = false;
        prevWasUnboundedDot = false;
      }
      i++;
      continue;
    }

    if (ch === '[') {
      inClass = true;
      lastClosedGroup = null;
      prevAtomWasDot = false;
      prevWasUnboundedDot = false;
      i++;
      if (pattern[i] === '^') i++;
      if (pattern[i] === ']') i++;
      continue;
    }

    if (ch === '(') {
      if (stack.length >= MAX_REGEX_DEPTH) return false;
      let start = i + 1;
      if (pattern[start] === '?') {
        const rest = pattern.slice(start);
        const named = rest.match(/^\?<[^!=][^>]*>/);
        if (named) start += named[0].length;
        else if (rest.startsWith('?<=') || rest.startsWith('?<!')) start += 3;
        else if (rest.startsWith('?:') || rest.startsWith('?=') || rest.startsWith('?!')) start += 2;
      }
      stack.push({ hasQuantifier: false, hasAlternation: false, branches: [], curBranchStart: start });
      lastClosedGroup = null;
      prevAtomWasDot = false;
      prevWasUnboundedDot = false;
      i = start;
      continue;
    }

    if (ch === '|') {
      const top = stack[stack.length - 1];
      if (top) {
        top.hasAlternation = true;
        top.branches.push(pattern.slice(top.curBranchStart, i));
        top.curBranchStart = i + 1;
      }
      lastClosedGroup = null;
      prevAtomWasDot = false;
      prevWasUnboundedDot = false;
      i++;
      continue;
    }

    if (ch === ')') {
      const frame = stack.pop();
      if (!frame) return false;
      frame.branches.push(pattern.slice(frame.curBranchStart, i));
      const parent = stack[stack.length - 1];
      if (frame.hasQuantifier && parent) parent.hasQuantifier = true;
      lastClosedGroup = frame;
      prevAtomWasDot = false;
      prevWasUnboundedDot = false;
      i++;
      continue;
    }

    let isQuantifier = false;
    let isRepeating = false;
    let isUnbounded = false;
    if (ch === '+' || ch === '*') {
      isQuantifier = true;
      isRepeating = true;
      isUnbounded = true;
      i++;
    } else if (ch === '?') {
      isQuantifier = true;
      i++;
    } else if (ch === '{') {
      const m = pattern.slice(i).match(/^\{(\d+)(?:,(\d*))?\}/);
      if (m) {
        const min = Number(m[1]);
        const hasComma = m[0].includes(',');
        const max = hasComma ? (m[2] ? Number(m[2]) : Infinity) : min;
        if (min > MAX_REGEX_REPEAT || (Number.isFinite(max) && max > MAX_REGEX_REPEAT)) return false;
        isQuantifier = true;
        isRepeating = max > 1;
        isUnbounded = !Number.isFinite(max);
        i += m[0].length;
      }
    }

    if (isQuantifier) {
      if (pattern[i] === '?') i++; // 懒惰修饰符
      if (lastClosedGroup && isRepeating) {
        if (lastClosedGroup.hasQuantifier) return false;
        if (lastClosedGroup.hasAlternation) {
          const branches = lastClosedGroup.branches.map((b) => b.toLowerCase());
          const hasRiskyBranch = branches.some((b) => b.length === 0 || /[.[(]|\\[wdsWDS]/.test(b));
          if (hasRiskyBranch) return false;
          for (let a = 0; a < branches.length; a++) {
            for (let b = a + 1; b < branches.length; b++) {
              const ba = branches[a]!;
              const bb = branches[b]!;
              if (ba[0] === bb[0] || ba.startsWith(bb) || bb.startsWith(ba)) return false;
            }
          }
        }
      }
      const top = stack[stack.length - 1];
      if (top) top.hasQuantifier = true;
      if (prevAtomWasDot && isUnbounded) {
        unboundedDotCount++;
        if (prevWasUnboundedDot || unboundedDotCount >= 3) return false;
        prevWasUnboundedDot = true;
      } else {
        prevWasUnboundedDot = false;
      }
      lastClosedGroup = null;
      prevAtomWasDot = false;
      continue;
    }

    prevAtomWasDot = ch === '.';
    lastClosedGroup = null;
    if (ch !== '.') prevWasUnboundedDot = false;
    i++;
  }

  return !inClass && stack.length === 0;
}

const regexCache = new Map<string, RegExp | null>();

function getCompiledRegex(pattern: string): RegExp | null {
  if (regexCache.has(pattern)) {
    const cached = regexCache.get(pattern)!;
    regexCache.delete(pattern);
    regexCache.set(pattern, cached);
    return cached;
  }
  let re: RegExp | null = null;
  if (isSafeRegexPattern(pattern)) {
    try {
      re = new RegExp(pattern, 'i');
    } catch {
      re = null;
    }
  }
  if (regexCache.size >= REGEX_CACHE_MAX) {
    const first = regexCache.keys().next();
    if (!first.done) regexCache.delete(first.value);
  }
  regexCache.set(pattern, re);
  return re;
}

function compileRule(rule: CustomAdRule): ((uri: string) => boolean) | null {
  const p = rule.pattern.trim();
  if (!p) return null;
  if (rule.kind === 'host') {
    const h = p.toLowerCase();
    return (uri) => {
      const host = parts(uri).host.toLowerCase().replace(/:\d+$/, '');
      return host === h || host.endsWith(`.${h}`);
    };
  }
  if (rule.kind === 'path') return (uri) => parts(uri).path.includes(p);
  const re = getCompiledRegex(p);
  if (!re) return null;
  return (uri) => re.test(uri.length > MAX_REGEX_INPUT_LEN ? uri.slice(0, MAX_REGEX_INPUT_LEN) : uri);
}

const round = (n: number) => Math.round(n * 1000) / 1000;

export function analyzeAds(playlist: MediaPlaylist, opts: AdFilterOptions = {}): AdReport {
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD;
  const maxRatio = opts.maxRemoveRatio ?? DEFAULT_MAX_RATIO;
  const segs = playlist.segments;
  const rules = (opts.rules ?? []).map((r) => ({ rule: r, test: compileRule(r) })).filter((r) => r.test);

  // 按 DISCONTINUITY 切段
  const ranges: [number, number][] = [];
  let start = 0;
  for (let i = 1; i < segs.length; i++) {
    if (segs[i]!.discontinuity) {
      ranges.push([start, i]);
      start = i;
    }
  }
  ranges.push([start, segs.length]);

  const totalSec = segs.reduce((s, x) => s + x.duration, 0);
  const dirMode = weightedMode(segs.map((s) => ({ key: dirTemplate(s.uri), weight: s.duration || 1 })));
  const hostMode = weightedMode(segs.map((s) => ({ key: parts(s.uri).host, weight: s.duration || 1 })));
  const durMode = weightedMode(segs.map((s) => ({ key: s.duration.toFixed(1), weight: 1 })));
  // 没有明显的主目录 / 主域名时（比如整片分散在多个目录），对应规则不参与打分
  const mainDir = dirMode.share >= 0.5 ? dirMode.key : null;
  const mainHost = hostMode.share >= 0.5 ? hostMode.key : null;
  const mainDuration = durMode.share >= 0.5 ? durMode.key : null;

  // 统计每个分片路径在多少个不同分段中出现过（用于 R6 片内重复广告识别）
  const segGroupCount = new Map<string, number>();
  if (ranges.length > 1) {
    for (const [from, to] of ranges) {
      const seen = new Set<string>();
      for (let i = from; i < to; i++) seen.add(stripQuery(segs[i]!.uri));
      for (const k of seen) segGroupCount.set(k, (segGroupCount.get(k) ?? 0) + 1);
    }
  }

  const groups: AdGroupReport[] = ranges.map(([from, to], index) => {
    const g = segs.slice(from, to);
    const edge = index === 0 || index === ranges.length - 1;
    const durationSec = round(g.reduce((s, x) => s + x.duration, 0));
    const hits: AdRuleHit[] = [];
    const dirs = g.map((s) => dirTemplate(s.uri));
    const hosts = g.map((s) => parts(s.uri).host);
    const isMainDir = mainDir != null && dirs.some((d) => d === mainDir);
    const removed: number[] = [];

    // 自定义规则：分片级别命中并累加该分片的自定义规则分值
    const customSegScore = new Map<number, number>();
    for (const { rule, test } of rules) {
      const matched = g.map((s, i) => (test!(s.uri) ? from + i : -1)).filter((i) => i >= 0);
      if (matched.length) {
        hits.push({ rule: `C${rule.id}`, points: rule.points, detail: rule.name });
        for (const i of matched) customSegScore.set(i, (customSegScore.get(i) ?? 0) + rule.points);
      }
    }

    let isRepeated = false;
    if (ranges.length > 1) {
      if (mainDir != null && dirs.every((d) => d !== mainDir)) hits.push({ rule: 'R1', points: 40 });
      if (mainHost != null && hosts.every((h) => h !== mainHost)) hits.push({ rule: 'R2', points: 30 });
      if (!edge && durationSec >= 3 && durationSec <= 60) hits.push({ rule: 'R3', points: 20 });
      if (!edge) {
        const prev = segs[from - 1];
        const next = segs[to];
        if (prev && next && isSequential(prev.uri, next.uri)) hits.push({ rule: 'R4', points: 30 });
      }
      if (mainDuration != null && g.some((s) => s.duration.toFixed(1) !== mainDuration)) {
        hits.push({ rule: 'R5', points: 10 });
      }
      const repeatedCount = g.filter((s) => (segGroupCount.get(stripQuery(s.uri)) ?? 0) >= 2).length;
      isRepeated = g.length > 0 && repeatedCount * 2 >= g.length;
      if (isRepeated) hits.push({ rule: 'R6', points: 40 });
    }

    const score = hits.reduce((s, h) => s + h.points, 0);
    if (ranges.length > 1 && score >= threshold && (!edge || durationSec <= EDGE_AD_MAX_SEC || isRepeated)) {
      for (let i = from; i < to; i++) removed.push(i);
    } else if (customSegScore.size) {
      // 受首尾保护的段或单段列表：只有该分片命中的自定义规则累加分达到阈值才移除
      const hitSegs = [...customSegScore.entries()]
        .filter(([, pts]) => pts >= threshold)
        .map(([i]) => i)
        .sort((a, b) => a - b);
      removed.push(...hitSegs);
    }
    return {
      index,
      start: from,
      count: g.length,
      durationSec,
      dir: dirs[0] ?? '',
      host: hosts[0] ?? '',
      sample: g[0]?.uri ?? '',
      edge,
      isMainDir,
      hits,
      score,
      removed,
    };
  });

  const removedIdx = new Set(groups.flatMap((g) => g.removed));
  const removedSec = round([...removedIdx].reduce((s, i) => s + segs[i]!.duration, 0));
  let skipped: string | null = null;
  if (removedIdx.size === segs.length) skipped = '所有分片都会被移除，判定异常，未过滤';
  else if (totalSec > 0 && removedSec / totalSec > maxRatio) {
    skipped = `移除时长 ${Math.round(removedSec)} 秒，超过全片的 ${Math.round(maxRatio * 100)}%，判定异常，未过滤`;
  }

  return {
    groups,
    mainDir,
    mainHost,
    mainDuration,
    totalSec: round(totalSec),
    removedSec: skipped ? 0 : removedSec,
    removedSegments: skipped ? 0 : removedIdx.size,
    removedGroups: skipped ? 0 : groups.filter((g) => g.removed.length).length,
    threshold,
    skipped,
  };
}

// ---------------------------------------------------------------- 输出

/** 输出 media playlist，跳过 removed 中的分片；被删分片上的 KEY / MAP 会补到下一个保留的分片前 */
export function serializeMedia(playlist: MediaPlaylist, removed: ReadonlySet<number> = new Set()): string {
  const out = [...playlist.header];
  let lastKey: string | null = null;
  let lastMap: string | null = null;
  let first = true;
  playlist.segments.forEach((s, i) => {
    if (removed.has(i)) return;
    const rest = s.tags.filter((t) => {
      const n = tagName(t);
      if (n === '#EXT-X-KEY' || n === '#EXT-X-MAP') return false;
      if (first && t === '#EXT-X-DISCONTINUITY') return false;
      return true;
    });
    if (s.map !== lastMap && s.map) out.push(s.map);
    if (s.key !== lastKey) out.push(s.key ?? '#EXT-X-KEY:METHOD=NONE');
    lastKey = s.key;
    lastMap = s.map;
    out.push(...rest, `#EXTINF:${s.duration.toFixed(3)},${s.title}`, s.uri);
    first = false;
  });
  out.push(...playlist.footer);
  return `${out.join('\n')}\n`;
}

/** 输出 master playlist；子播放列表地址交给 mapPlaylist 改写（服务端用来套代理） */
export function serializeMaster(playlist: MasterPlaylist, mapPlaylist: (uri: string) => string): string {
  const out: string[] = [];
  let expectUri = false;
  for (const line of playlist.lines) {
    if (line.startsWith('#')) {
      const n = tagName(line);
      if (n === '#EXT-X-MEDIA' || n === '#EXT-X-I-FRAME-STREAM-INF') out.push(mapTagUri(line, mapPlaylist));
      else out.push(line);
      expectUri = n === '#EXT-X-STREAM-INF';
      continue;
    }
    out.push(expectUri ? mapPlaylist(line) : line);
    expectUri = false;
  }
  return `${out.join('\n')}\n`;
}

/** 一步完成：识别并去除广告，返回新的 m3u8 文本和报告 */
export function filterMediaPlaylist(playlist: MediaPlaylist, opts: AdFilterOptions = {}) {
  const report = analyzeAds(playlist, opts);
  const removed = report.skipped ? new Set<number>() : new Set(report.groups.flatMap((g) => g.removed));
  return { text: serializeMedia(playlist, removed), report };
}
