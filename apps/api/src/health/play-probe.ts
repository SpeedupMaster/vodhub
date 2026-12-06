import { parsePlaylist } from '@vodhub/shared';
import type { FetchLike } from '../collector/applecms.ts';
import { readTextLimited, type SafeFetchOptions, safeFetch } from '../net/safe-fetch.ts';

/** 测速时下载第一个 ts 的前 512KB */
export const SAMPLE_BYTES = 512 * 1024;
/** 低于这个速度记为失败 */
export const MIN_SPEED_KBPS = 300;
const M3U8_TIMEOUT_MS = 8_000;
const MAX_PLAYLIST_BYTES = 5 * 1024 * 1024;
const SEGMENT_TIMEOUT_MS = 15_000;

export interface PlayProbeResult {
  ok: boolean;
  /** 拉取 m3u8（含 master → 子列表）耗时 */
  latencyMs: number | null;
  speedKBps: number | null;
  detail: string;
}

export type PlayProbeOptions = Omit<SafeFetchOptions, 'fetch'>;

const UA = { 'user-agent': 'Mozilla/5.0 (VodHub health)', accept: '*/*' };

function reason(err: unknown, timeoutMs: number) {
  if (err instanceof Error) return err.name === 'TimeoutError' ? `超时（>${timeoutMs}ms）` : err.message;
  return String(err);
}

async function fetchPlaylist(
  fetchImpl: FetchLike,
  url: string,
  headers: Record<string, string>,
  opts: PlayProbeOptions,
) {
  const res = await safeFetch(
    url,
    { headers: { ...UA, ...headers }, signal: AbortSignal.timeout(M3U8_TIMEOUT_MS) },
    { ...opts, fetch: fetchImpl, maxRedirects: opts.maxRedirects ?? 5 },
  );
  if (!res.ok) throw new Error(`m3u8 ${res.status}`);
  const text = await readTextLimited(res, MAX_PLAYLIST_BYTES, 'm3u8 文件过大');
  return parsePlaylist(text, res.url || url);
}

/** 读取响应体，最多 limit 字节后中止 */
async function readUpTo(res: Response, limit: number): Promise<number> {
  if (!res.body) return (await res.arrayBuffer()).byteLength;
  const reader = res.body.getReader();
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total >= limit) break;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  return total;
}

/**
 * 播放层检测一集：拉 m3u8（master 取第一个子列表）→ 解析 → 下载第一个分片的前 512KB 测速。
 * m3u8 拉不到、分片 4xx/5xx、速度低于 300KB/s 都记为失败。
 */
export async function probeEpisode(
  fetchImpl: FetchLike,
  url: string,
  headers: Record<string, string> = {},
  opts: PlayProbeOptions = {},
): Promise<PlayProbeResult> {
  const t0 = performance.now();
  let latencyMs: number | null = null;
  let segUrl: string;
  try {
    let pl = await fetchPlaylist(fetchImpl, url, headers, opts);
    if (pl.kind === 'master') {
      const variant = pl.variants[0];
      if (!variant) return { ok: false, latencyMs: null, speedKBps: null, detail: 'master 列表没有子列表' };
      pl = await fetchPlaylist(fetchImpl, variant.uri, headers, opts);
      if (pl.kind === 'master')
        return { ok: false, latencyMs: null, speedKBps: null, detail: '子列表仍是 master 列表' };
    }
    latencyMs = Math.round(performance.now() - t0);
    const first = pl.segments[0];
    if (!first) return { ok: false, latencyMs, speedKBps: null, detail: 'm3u8 没有分片' };
    segUrl = first.uri;
  } catch (err) {
    return { ok: false, latencyMs, speedKBps: null, detail: reason(err, M3U8_TIMEOUT_MS) };
  }

  const t1 = performance.now();
  try {
    const res = await safeFetch(
      segUrl,
      {
        headers: { ...UA, ...headers, range: `bytes=0-${SAMPLE_BYTES - 1}` },
        signal: AbortSignal.timeout(SEGMENT_TIMEOUT_MS),
      },
      { ...opts, fetch: fetchImpl, maxRedirects: opts.maxRedirects ?? 5 },
    );
    if (!res.ok) return { ok: false, latencyMs, speedKBps: null, detail: `m3u8 ${latencyMs}ms · ts ${res.status}` };
    const bytes = await readUpTo(res, SAMPLE_BYTES);
    if (bytes === 0) return { ok: false, latencyMs, speedKBps: null, detail: `m3u8 ${latencyMs}ms · ts 内容为空` };
    const sec = Math.max((performance.now() - t1) / 1000, 0.001);
    const speedKBps = Math.round(bytes / 1024 / sec);
    if (speedKBps < MIN_SPEED_KBPS) {
      return {
        ok: false,
        latencyMs,
        speedKBps,
        detail: `m3u8 ${latencyMs}ms · ts ${speedKBps}KB/s 低于 ${MIN_SPEED_KBPS}KB/s`,
      };
    }
    return { ok: true, latencyMs, speedKBps, detail: `m3u8 ${latencyMs}ms · ts ${speedKBps}KB/s` };
  } catch (err) {
    return {
      ok: false,
      latencyMs,
      speedKBps: null,
      detail: `m3u8 ${latencyMs}ms · ts ${reason(err, SEGMENT_TIMEOUT_MS)}`,
    };
  }
}

/** 只确认这一集的 m3u8 能拉到并且有分片（追剧提醒前的“可播放校验”，不下载分片） */
export async function playlistPlayable(
  fetchImpl: FetchLike,
  url: string,
  headers: Record<string, string> = {},
  opts: PlayProbeOptions = {},
): Promise<boolean> {
  try {
    let pl = await fetchPlaylist(fetchImpl, url, headers, opts);
    if (pl.kind === 'master') {
      const variant = pl.variants[0];
      if (!variant) return false;
      pl = await fetchPlaylist(fetchImpl, variant.uri, headers, opts);
    }
    return pl.kind === 'media' && pl.segments.length > 0;
  } catch {
    return false;
  }
}
