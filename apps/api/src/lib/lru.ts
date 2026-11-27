export interface TtlLruOptions {
  /** 最大缓存条目数 */
  maxSize: number;
  /** 默认过期时长（毫秒） */
  ttlMs: number;
  /** 可选时钟函数（默认 Date.now） */
  now?: () => number;
  /** 访问命中时是否顺延过期时间（默认 false，仅刷新 LRU 顺序） */
  slidingTtl?: boolean;
}

interface CacheEntry<V> {
  value: V;
  expiresAt: number;
}

/**
 * 有界 TTL + LRU 内存缓存。
 * - get() 命中时刷新 LRU 位置（移至最近使用），可选顺延 TTL；
 * - 写入超容时优先清理已过期项，再淘汰最久未使用的队头项；
 * - 允许缓存 null 等假值（未命中返回 undefined）。
 */
export class TtlLruCache<K, V> {
  private readonly map = new Map<K, CacheEntry<V>>();
  private readonly maxSize: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly slidingTtl: boolean;

  constructor(opts: TtlLruOptions) {
    this.maxSize = Math.max(1, Math.floor(opts.maxSize));
    this.ttlMs = Math.max(1, opts.ttlMs);
    this.now = opts.now ?? Date.now;
    this.slidingTtl = opts.slidingTtl ?? false;
  }

  get(key: K): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    const now = this.now();
    if (entry.expiresAt <= now) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    if (this.slidingTtl) entry.expiresAt = now + this.ttlMs;
    this.map.set(key, entry);
    return entry.value;
  }

  /** 读取但不刷新 LRU 顺序（仍会剔除已过期项） */
  peek(key: K): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.map.delete(key);
      return undefined;
    }
    return entry.value;
  }

  has(key: K): boolean {
    return this.peek(key) !== undefined;
  }

  set(key: K, value: V, ttlMs = this.ttlMs): this {
    const now = this.now();
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxSize) {
      this.pruneExpired(now);
      while (this.map.size >= this.maxSize) {
        const first = this.map.keys().next();
        if (first.done) break;
        this.map.delete(first.value);
      }
    }
    this.map.set(key, { value, expiresAt: now + Math.max(1, ttlMs) });
    return this;
  }

  delete(key: K): boolean {
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  /** 主动清理全部已过期条目，返回清理条数 */
  prune(): number {
    return this.pruneExpired(this.now());
  }

  get size(): number {
    return this.map.size;
  }

  private pruneExpired(now: number): number {
    let removed = 0;
    for (const [k, entry] of this.map) {
      if (entry.expiresAt <= now) {
        this.map.delete(k);
        removed++;
      }
    }
    return removed;
  }
}
