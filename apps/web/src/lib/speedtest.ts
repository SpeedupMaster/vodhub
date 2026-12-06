import { type Playlist, parsePlaylist } from '@vodhub/shared';

export interface SpeedResult {
  ok: boolean;
  /** 拿到播放列表的耗时（毫秒），近似起播等待 */
  latencyMs: number;
  /** 下载分片的速度（字节 / 秒） */
  bytesPerSec: number;
  error?: string;
}

/** 每条线路最多下载这么多分片数据 */
const MAX_BYTES = 1.5 * 1024 * 1024;
/** 下载分片最多花这么久 */
const MAX_SEGMENT_MS = 5000;
const PLAYLIST_TIMEOUT_MS = 8000;

/** 带超时的取文本（不用 AbortSignal.any，照顾旧一点的 Safari） */
async function getText(url: string, signal: AbortSignal) {
  const ctl = new AbortController();
  const stop = () => ctl.abort(signal.aborted ? signal.reason : new DOMException('timeout', 'TimeoutError'));
  const timer = setTimeout(stop, PLAYLIST_TIMEOUT_MS);
  signal.addEventListener('abort', stop, { once: true });
  try {
    // 不用缓存：正在播放的线路，播放器已经拉过列表和第一个分片，读缓存会测出假的高速度
    const res = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

function reason(e: unknown): string {
  if (e instanceof DOMException && e.name === 'TimeoutError') return '超时';
  if (e instanceof DOMException && e.name === 'AbortError') return '已取消';
  if (e instanceof TypeError) return '连不上（网络或跨域）';
  return e instanceof Error ? e.message : String(e);
}

export interface MeasureOptions {
  /** 最多下载多少字节即停止测速（默认 1.5 MB；后台轻探测可传 512 KB） */
  maxBytes?: number;
  /** 下载分片最长耗时（毫秒，默认 5000） */
  maxSegmentMs?: number;
}

/**
 * 测一条线路：取播放列表（master 取第一个码率）记延迟，再下载第一个分片（默认最多 1.5 MB / 5 秒）算速度。
 * 用的是播放器实际会用的地址，所以走去广告代理的线路测的是“服务器中转”的速度。
 */
export async function measure(url: string, signal: AbortSignal, opts?: MeasureOptions): Promise<SpeedResult> {
  const maxBytes = opts?.maxBytes ?? MAX_BYTES;
  const maxSegmentMs = opts?.maxSegmentMs ?? MAX_SEGMENT_MS;
  const t0 = performance.now();
  let latencyMs = 0;
  try {
    let text = await getText(url, signal);
    latencyMs = Math.round(performance.now() - t0);
    let list: Playlist = parsePlaylist(text, new URL(url, location.href).href);
    if (list.kind === 'master') {
      const v = list.variants[0];
      if (!v) throw new Error('列表里没有视频');
      text = await getText(v.uri, signal);
      list = parsePlaylist(text, v.uri);
    }
    if (list.kind !== 'media' || !list.segments.length) throw new Error('列表里没有分片');

    const seg = list.segments[0]!;
    const ctl = new AbortController();
    const stop = () => ctl.abort();
    signal.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(stop, maxSegmentMs);
    const s0 = performance.now();
    let bytes = 0;
    try {
      const res = await fetch(seg.uri, { signal: ctl.signal, cache: 'no-store' });
      if (!res.ok || !res.body) throw new Error(`分片 HTTP ${res.status}`);
      const reader = res.body.getReader();
      try {
        while (bytes < maxBytes) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
        }
      } catch (e) {
        // 到了时间上限：用已经下载的部分算速度
        if (!ctl.signal.aborted || signal.aborted) throw e;
      } finally {
        void reader.cancel().catch(() => {});
      }
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
    if (!bytes) throw new Error('分片下载不到数据');
    const sec = Math.max(0.05, (performance.now() - s0) / 1000);
    return { ok: true, latencyMs, bytesPerSec: bytes / sec };
  } catch (e) {
    return { ok: false, latencyMs, bytesPerSec: 0, error: reason(e) };
  }
}

export function speedText(bps: number): string {
  const mb = bps / 1024 / 1024;
  return mb >= 1 ? `${mb.toFixed(1)} MB/s` : `${Math.max(1, Math.round(bps / 1024))} KB/s`;
}
