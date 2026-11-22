/**
 * 本机线路速度记录（M9）：前端存在 localStorage；打开“在我的设备间同步”后才合并到服务器（M11）。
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
/** 比原本排第一的线路快这么多倍才调整 */
export const SPEED_ADVANTAGE = 1.25;
const MAX_ENTRIES = 200;

export const speedKey = (sourceId: number, proxied: boolean) => `${sourceId}:${proxied ? 'p' : 'd'}`;

const fresh = (s: SpeedSample | undefined, now: number): s is SpeedSample => !!s && now - s.at < SPEED_TTL_MS;

/**
 * 记一次速度。alpha 是新样本的权重：手动测速 0.7，播放时被动采样 0.3。
 * bps 为 0 表示这次失败：把记录减半，不直接清零（偶尔一次失败不代表这条线路不行）。
 */
export function recordSpeed(book: SpeedBook, key: string, bps: number, now: number, alpha = 0.3): SpeedBook {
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

// ---------------------------------------------------------------- 多设备同步（M11）

/** 服务器上同一账号的测速记录：各台设备打开同步后合并到这里 */
export interface SpeedSync {
  book: SpeedBook;
  /** 最近一次“清除测速记录”的时间（毫秒）；比它早的记录不再采用，避免别的设备把清掉的记录又传回来 */
  clearedAt: number | null;
}

/**
 * 合并两份记录：同一条线路取较新的那次（时间相同取样本多的），比 clearedAt 早的丢掉，再按过期 / 数量裁剪。
 * 满足交换律和幂等，几台设备按任意顺序同步结果都一样。
 */
export function mergeSpeeds(a: SpeedBook, b: SpeedBook, now: number, clearedAt: number | null = null): SpeedBook {
  const out: SpeedBook = {};
  for (const book of [a, b]) {
    for (const [k, s] of Object.entries(book)) {
      if (clearedAt != null && s.at <= clearedAt) continue;
      const cur = out[k];
      if (!cur || s.at > cur.at || (s.at === cur.at && (s.n > cur.n || (s.n === cur.n && s.bps > cur.bps)))) out[k] = s;
    }
  }
  return pruneSpeeds(out, now);
}
