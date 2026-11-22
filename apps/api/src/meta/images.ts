import { createHash } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { mkdir, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { asc, eq } from 'drizzle-orm';
import type { FetchLike } from '../collector/applecms.ts';
import type { Logger } from '../collector/collector.ts';
import type { Db } from '../db/client.ts';
import { sources, videoSources, videos } from '../db/schema.ts';
import type { TmdbService } from './tmdb.ts';

export type ImageKind = 'poster' | 'backdrop';

const WIDTHS: Record<ImageKind, number[]> = { poster: [200, 300, 400, 600], backdrop: [780, 1280] };
const DEFAULT_WIDTH: Record<ImageKind, number> = { poster: 400, backdrop: 1280 };
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const FAIL_TTL_MS = 3600_000;
const TIMEOUT_MS = 15_000;
const EXT: Record<string, string> = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/avif': 'avif' };
const TYPES = Object.fromEntries(Object.entries(EXT).map(([t, e]) => [e, t]));

export type LookupFn = (host: string) => Promise<{ address: string }[]>;

export interface ImageResult {
  file: string;
  contentType: string;
  etag: string;
}

export class ImageError extends Error {}

/** 是否内网 / 本机 / 保留地址：图片代理不允许访问这些地址（防 SSRF） */
export function isPrivateAddress(ip: string): boolean {
  let v4 = isIP(ip) === 4 ? ip : null;
  const lower = ip.toLowerCase();
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) v4 = mapped[1]!;
  if (v4) {
    const [a, b] = v4.split('.').map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b < 128) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b < 32) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  return lower === '::' || lower === '::1' || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || /^ff/.test(lower);
}

/** 按文件头判断是不是图片（有的源返回 application/octet-stream） */
function sniff(buf: Uint8Array): string | null {
  const hex = Buffer.from(buf.subarray(0, 12)).toString('hex');
  if (hex.startsWith('ffd8ff')) return 'image/jpeg';
  if (hex.startsWith('89504e47')) return 'image/png';
  if (hex.startsWith('47494638')) return 'image/gif';
  if (hex.startsWith('52494646') && hex.slice(16, 24) === '57454250') return 'image/webp';
  if (hex.slice(8, 24) === '6674797061766966') return 'image/avif';
  return null;
}

type Sharp = (input: Buffer) => { resize(o: object): ReturnType<Sharp>; webp(o: object): ReturnType<Sharp>; toBuffer(): Promise<Buffer> };
let sharpLoader: Promise<Sharp | null> | null = null;
/** sharp 是可选依赖：装了就缩放并转成 WebP，没装就原样缓存 */
function loadSharp(): Promise<Sharp | null> {
  sharpLoader ??= import('sharp' as string).then(
    (m: { default: Sharp }) => m.default,
    () => null,
  );
  return sharpLoader;
}

/**
 * 海报 / 背景图代理：
 * 资源站的海报常有防盗链、http 混合内容、动不动就失效，统一由服务端拉取并缓存到磁盘，
 * 原图失效时回退到 TMDB 海报。只代理数据库里记录的地址，不接受任意 URL。
 */
export class ImageService {
  private failed = new Map<string, number>();
  private inflight = new Map<string, Promise<ImageResult | null>>();
  private fetchFn: FetchLike;
  private lookup: LookupFn;
  private now: () => number;
  private log?: Logger;
  private lastCleanup = 0;

  constructor(
    private db: Db,
    private tmdb: TmdbService,
    private opts: {
      dir: string;
      maxMb: number;
      enabled: boolean;
      /** 允许访问内网地址（开发环境 / 测试） */
      allowPrivate?: boolean;
      fetch?: FetchLike;
      lookup?: LookupFn;
      now?: () => number;
      log?: Logger;
    },
  ) {
    this.fetchFn = opts.fetch ?? fetch;
    this.lookup = opts.lookup ?? ((host) => dnsLookup(host, { all: true }));
    this.now = opts.now ?? Date.now;
    this.log = opts.log;
  }

  get enabled() {
    return this.opts.enabled;
  }

  get dir() {
    return this.opts.dir;
  }

  static snapWidth(kind: ImageKind, w: number | undefined) {
    const list = WIDTHS[kind];
    if (!w) return DEFAULT_WIDTH[kind];
    return list.find((x) => x >= w) ?? list.at(-1)!;
  }

  /** 这部影片这种图的候选原图地址（按优先级） */
  async candidates(kind: ImageKind, videoId: number): Promise<{ urls: string[]; headers: Record<string, string> } | null> {
    const [v] = await this.db
      .select({ poster: videos.poster, tmdbPoster: videos.tmdbPoster, backdrop: videos.backdrop })
      .from(videos)
      .where(eq(videos.id, videoId));
    if (!v) return null;
    const urls: string[] = [];
    if (kind === 'poster') {
      if (v.poster && /^https?:\/\//i.test(v.poster)) urls.push(v.poster);
      const t = await this.tmdb.imageUrl(v.tmdbPoster, 'w500');
      if (t) urls.push(t);
    } else {
      const t = await this.tmdb.imageUrl(v.backdrop, 'w1280');
      if (t) urls.push(t);
    }
    const [src] = await this.db
      .select({ headers: sources.headers })
      .from(videoSources)
      .innerJoin(sources, eq(sources.id, videoSources.sourceId))
      .where(eq(videoSources.videoId, videoId))
      .orderBy(asc(videoSources.id))
      .limit(1);
    return { urls, headers: src?.headers ?? {} };
  }

  /** 返回缓存文件；拿不到时返回 null。关闭代理时用 redirect() */
  async get(kind: ImageKind, videoId: number, width?: number): Promise<ImageResult | null> {
    const c = await this.candidates(kind, videoId);
    if (!c || c.urls.length === 0) return null;
    const w = ImageService.snapWidth(kind, width);
    for (const url of c.urls) {
      const key = createHash('sha256').update(url).digest('hex').slice(0, 32) + '-' + w;
      const hit = await this.cached(key);
      if (hit) return hit;
      const until = this.failed.get(url);
      if (until && until > this.now()) continue;
      let p = this.inflight.get(key);
      if (!p) {
        p = this.download(url, key, w, url.startsWith('https://image.tmdb.org') ? {} : c.headers).finally(() => this.inflight.delete(key));
        this.inflight.set(key, p);
      }
      const r = await p;
      if (r) return r;
    }
    return null;
  }

  /** 关闭代理时直接跳到原图 */
  async redirect(kind: ImageKind, videoId: number) {
    const c = await this.candidates(kind, videoId);
    return c?.urls[0] ?? null;
  }

  private async cached(key: string): Promise<ImageResult | null> {
    for (const ext of Object.keys(TYPES)) {
      const file = join(this.opts.dir, `${key}.${ext}`);
      const st = await stat(file).catch(() => null);
      if (!st) continue;
      // 用修改时间记录“最近访问”，清理时按它淘汰；一天内只更新一次
      if (this.now() - st.mtimeMs > 86400_000) void utimes(file, new Date(), new Date()).catch(() => {});
      return { file, contentType: TYPES[ext]!, etag: `"${key}"` };
    }
    return null;
  }

  private async download(url: string, key: string, w: number, headers: Record<string, string>): Promise<ImageResult | null> {
    try {
      const { body, type } = await this.fetchImage(url, headers);
      let out = body;
      let outType = type;
      const sharp = await loadSharp();
      if (sharp && type !== 'image/gif') {
        try {
          out = await sharp(body).resize({ width: w, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
          outType = 'image/webp';
        } catch (err) {
          this.log?.debug?.({ err, url }, '图片转码失败，按原图缓存');
        }
      }
      await mkdir(this.opts.dir, { recursive: true });
      const file = join(this.opts.dir, `${key}.${EXT[outType]}`);
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, out);
      await rename(tmp, file);
      if (this.now() - this.lastCleanup > 600_000) {
        this.lastCleanup = this.now();
        void this.cleanup().catch(() => {});
      }
      return { file, contentType: outType, etag: `"${key}"` };
    } catch (err) {
      this.failed.set(url, this.now() + FAIL_TTL_MS);
      if (this.failed.size > 5000) this.failed.clear();
      this.log?.debug?.({ url, err: (err as Error).message }, '图片拉取失败');
      return null;
    }
  }

  private async checkHost(u: URL) {
    if (!/^https?:$/.test(u.protocol)) throw new ImageError('只支持 http / https');
    if (this.opts.allowPrivate) return;
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const addrs = isIP(host) ? [{ address: host }] : await this.lookup(host);
    if (addrs.length === 0 || addrs.some((a) => isPrivateAddress(a.address))) throw new ImageError('不允许访问内网地址');
  }

  private async fetchImage(url: string, headers: Record<string, string>): Promise<{ body: Buffer; type: string }> {
    let current = new URL(url);
    for (let i = 0; ; i++) {
      await this.checkHost(current);
      const res = await this.fetchFn(current.href, {
        headers: { 'user-agent': 'Mozilla/5.0 (VodHub image proxy)', accept: 'image/avif,image/webp,image/*;q=0.8', ...headers },
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        if (i >= MAX_REDIRECTS) throw new ImageError('重定向次数过多');
        current = new URL(res.headers.get('location')!, current);
        continue;
      }
      if (!res.ok || !res.body) throw new ImageError(`HTTP ${res.status}`);
      const len = Number(res.headers.get('content-length') ?? 0);
      if (len > MAX_BYTES) throw new ImageError('图片太大');
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) {
          await reader.cancel();
          throw new ImageError('图片太大');
        }
        chunks.push(value);
      }
      const body = Buffer.concat(chunks);
      const declared = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
      const type = sniff(body) ?? (EXT[declared] ? declared : null);
      if (!type) throw new ImageError('不是图片');
      return { body, type };
    }
  }

  async stats() {
    const files = await this.list();
    return { files: files.length, bytes: files.reduce((s, f) => s + f.size, 0) };
  }

  private async list() {
    const names = await readdir(this.opts.dir).catch(() => [] as string[]);
    const out: { file: string; size: number; mtime: number }[] = [];
    for (const n of names) {
      if (!/^[0-9a-f]{32}-\d+\.\w+$/.test(n)) continue;
      const st = await stat(join(this.opts.dir, n)).catch(() => null);
      if (st) out.push({ file: join(this.opts.dir, n), size: st.size, mtime: st.mtimeMs });
    }
    return out;
  }

  /** 超过容量上限时，按最近访问时间从旧到新删除，删到上限的 90% */
  async cleanup() {
    const files = await this.list();
    let total = files.reduce((s, f) => s + f.size, 0);
    const limit = this.opts.maxMb * 1024 * 1024;
    if (total <= limit) return 0;
    let removed = 0;
    for (const f of files.sort((a, b) => a.mtime - b.mtime)) {
      if (total <= limit * 0.9) break;
      await rm(f.file, { force: true });
      total -= f.size;
      removed++;
    }
    return removed;
  }

  /** 清空全部缓存 */
  async clear() {
    const files = await this.list();
    for (const f of files) await rm(f.file, { force: true });
    this.failed.clear();
    return files.length;
  }

  async sharpAvailable() {
    return (await loadSharp()) != null;
  }
}
