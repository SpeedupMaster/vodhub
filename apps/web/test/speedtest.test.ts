import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { measure, speedText } from '../src/lib/speedtest.ts';

function streamFromChunks(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  let idx = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (idx < chunks.length) controller.enqueue(chunks[idx++]!);
      else controller.close();
    },
  });
}

describe('speedtest', () => {
  const origFetch = globalThis.fetch;
  const origLocation = globalThis.location;

  beforeEach(() => {
    vi.stubGlobal('location', { href: 'http://vodhub.test/play/1' });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    globalThis.fetch = origFetch;
    if (origLocation) globalThis.location = origLocation;
  });

  it('formats speedText in KB/s and MB/s', () => {
    expect(speedText(512)).toBe('1 KB/s');
    expect(speedText(500 * 1024)).toBe('500 KB/s');
    expect(speedText(1024 * 1024)).toBe('1.0 MB/s');
    expect(speedText(2.5 * 1024 * 1024)).toBe('2.5 MB/s');
  });

  it('measures media playlist and downloads first segment', async () => {
    const playlist = '#EXTM3U\n#EXTINF:5.0,\nseg0.ts\n';
    const payload = new Uint8Array(64 * 1024);
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('.m3u8')) return new Response(playlist, { status: 200 });
      if (url === 'http://cdn.test/hls/seg0.ts') {
        return new Response(streamFromChunks([payload]), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await measure('http://cdn.test/hls/index.m3u8', new AbortController().signal);
    expect(res.ok).toBe(true);
    expect(res.bytesPerSec).toBeGreaterThan(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('follows master playlist to first variant', async () => {
    const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000\n720p/index.m3u8\n';
    const media = '#EXTM3U\n#EXTINF:4.0,\nchunk.ts\n';
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === 'http://cdn.test/master.m3u8') return new Response(master, { status: 200 });
      if (url === 'http://cdn.test/720p/index.m3u8') return new Response(media, { status: 200 });
      if (url === 'http://cdn.test/720p/chunk.ts')
        return new Response(streamFromChunks([new Uint8Array(32 * 1024)]), { status: 200 });
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await measure('http://cdn.test/master.m3u8', new AbortController().signal);
    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('returns "已取消" when externally aborted', async () => {
    const ctl = new AbortController();
    const fetchMock = vi.fn(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason ?? new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const p = measure('http://cdn.test/slow.m3u8', ctl.signal);
    ctl.abort(new DOMException('aborted', 'AbortError'));
    const res = await p;
    expect(res.ok).toBe(false);
    expect(res.error).toBe('已取消');
  });

  it('returns "超时" when playlist fetch exceeds 8s timeout', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason ?? new DOMException('timeout', 'TimeoutError'));
          });
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const p = measure('http://cdn.test/hang.m3u8', new AbortController().signal);
    await vi.advanceTimersByTimeAsync(8_100);
    const res = await p;
    expect(res.ok).toBe(false);
    expect(res.error).toBe('超时');
  });

  it('computes speed from partial bytes when segment download hits 5s time cap', async () => {
    vi.useFakeTimers();
    const media = '#EXTM3U\n#EXTINF:10.0,\npart.ts\n';
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('.m3u8')) return new Response(media, { status: 200 });
      let sent = false;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!sent) {
            sent = true;
            controller.enqueue(new Uint8Array(200 * 1024));
            return;
          }
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          });
        },
      });
      return new Response(body, { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const p = measure('http://cdn.test/part.m3u8', new AbortController().signal);
    await vi.advanceTimersByTimeAsync(5_100);
    const res = await p;
    expect(res.ok).toBe(true);
    expect(res.bytesPerSec).toBeGreaterThan(0);
  });

  it('respects custom maxBytes cap for lightweight background probing', async () => {
    const playlist = '#EXTM3U\n#EXTINF:5.0,\nseg0.ts\n';
    let chunksServed = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksServed++;
        controller.enqueue(new Uint8Array(64 * 1024));
        if (chunksServed >= 20) controller.close();
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) =>
        String(input).endsWith('.m3u8') ? new Response(playlist, { status: 200 }) : new Response(body, { status: 200 }),
      ),
    );

    const res = await measure('http://cdn.test/hls/index.m3u8', new AbortController().signal, { maxBytes: 128 * 1024 });
    expect(res.ok).toBe(true);
    expect(chunksServed).toBeLessThanOrEqual(4);
  });

  it('reports network TypeError cleanly', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    const res = await measure('http://cdn.test/cors.m3u8', new AbortController().signal);
    expect(res.ok).toBe(false);
    expect(res.error).toBe('连不上（网络或跨域）');
  });
});
