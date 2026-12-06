/**
 * 本机线路速度记录：前端存在 localStorage。
 * 按“源 + 走代理 / 直连”记录：同一个源换一集，通常还是同一个 CDN；走代理时测的是服务器中转的速度，和直连不是一回事。
 */

export interface SpeedSample {
  /** 字节 / 秒（指数加权平均） */
  bps: number;
  /** 最近一次记录的时间（毫秒） */
  at: number;
  /** 记录次数 */
  n: number;
}

export type SpeedBook = Record<string, SpeedSample>;

/** 超过 14 天的记录不再参考（网络环境会变） */
export const SPEED_TTL_MS = 14 * 24 * 3600_000;
/** 至少这么快才值得为它调整线路顺序（约 2 Mbps，够看 1080p） */
export const SPEED_MIN_GOOD = 256 * 1024;
/** 单路公网点播分片合理速度上限（64 MB/s ≈ 512 Mbps）；超出通常是浏览器磁盘/内存缓存命中导致的假高值 */
export const SPEED_MAX_PLAUSIBLE = 64 * 1024 * 1024;
/** 比原本排第一的线路快这么多倍才调整 */
export const SPEED_ADVANTAGE = 1.25;
const MAX_ENTRIES = 200;

export const speedKey = (sourceId: number, proxied: boolean) => `${sourceId}:${proxied ? 'p' : 'd'}`;

const fresh = (s: SpeedSample | undefined, now: number): s is SpeedSample =>
  !!s && now - s.at < SPEED_TTL_MS && Number.isFinite(s.bps) && s.bps >= 0 && s.bps <= SPEED_MAX_PLAUSIBLE;

/**
 * 记一次速度。alpha 是新样本的权重：手动测速 0.7，播放时被动采样 0.3。
 * bps 为 0 表示这次失败：把记录减半，不直接清零（偶尔一次失败不代表这条线路不行）。
 * 超过 SPEED_MAX_PLAUSIBLE 的异常极值（如命中本地缓存）直接忽略，避免污染均值。
 */
export function recordSpeed(book: SpeedBook, key: string, bps: number, now: number, alpha = 0.3): SpeedBook {
  if (!Number.isFinite(bps) || bps > SPEED_MAX_PLAUSIBLE) return pruneSpeeds(book, now);
  const old = book[key];
  let next: SpeedSample;
  if (!fresh(old, now)) next = { bps: Math.max(0, bps), at: now, n: 1 };
  else if (bps <= 0) next = { bps: old.bps / 2, at: now, n: old.n + 1 };
  else next = { bps: old.bps * (1 - alpha) + bps * alpha, at: now, n: old.n + 1 };
  const out: SpeedBook = { ...book, [key]: next };
  return pruneSpeeds(out, now);
}

/** 去掉过期的记录；太多时只留最近的 */
export function pruneSpeeds(book: SpeedBook, now: number): SpeedBook {
  const entries = Object.entries(book).filter(([, s]) => fresh(s, now));
  entries.sort((a, b) => b[1].at - a[1].at);
  return Object.fromEntries(entries.slice(0, MAX_ENTRIES));
}

/**
 * 按本机记录把最快的线路挪到第一位，其余保持原顺序。
 * 只考虑 usable 的候选（调用方排除熔断 / 最近多次失败的线路）；最快的要够快，并且明显快过原来的第一条。
 * 返回新顺序和被挪上来的候选（没调整时为 null）。
 */
export function preferFastest<T>(
  cands: T[],
  keyOf: (c: T) => string,
  usable: (c: T) => boolean,
  book: SpeedBook,
  now: number,
): { order: T[]; moved: T | null } {
  if (cands.length < 2) return { order: cands, moved: null };
  const bpsOf = (c: T) => {
    const s = book[keyOf(c)];
    return fresh(s, now) ? s.bps : null;
  };
  let best: T | null = null;
  let bestBps = 0;
  for (const c of cands) {
    const b = bpsOf(c);
    if (b != null && b > bestBps && usable(c)) {
      best = c;
      bestBps = b;
    }
  }
  const first = cands[0]!;
  if (!best || best === first || bestBps < SPEED_MIN_GOOD) return { order: cands, moved: null };
  const firstBps = bpsOf(first);
  if (firstBps != null && usable(first) && bestBps < firstBps * SPEED_ADVANTAGE) return { order: cands, moved: null };
  return { order: [best, ...cands.filter((c) => c !== best)], moved: best };
}
