import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearMediaSession,
  setMediaSessionPlaybackState,
  setMediaSessionPosition,
  updateMediaSession,
} from '../src/lib/mediaSession.ts';

class FakeMediaMetadata {
  title: string;
  artist: string;
  album: string;
  artwork: Array<{ src: string; sizes?: string; type?: string }>;

  constructor(init: MediaMetadataInit = {}) {
    this.title = init.title ?? '';
    this.artist = init.artist ?? '';
    this.album = init.album ?? '';
    this.artwork = (init.artwork ?? []).map((a) => ({ ...a }));
  }
}

function stubMediaSession() {
  const handlers = new Map<MediaSessionAction, MediaSessionActionHandler | null>();
  const setPositionState = vi.fn();
  const setActionHandler = vi.fn((action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
    handlers.set(action, handler);
  });
  const ms = {
    metadata: null as MediaMetadata | null,
    playbackState: 'none' as MediaSessionPlaybackState,
    setActionHandler,
    setPositionState,
  };
  vi.stubGlobal('MediaMetadata', FakeMediaMetadata);
  vi.stubGlobal('navigator', { mediaSession: ms });
  vi.stubGlobal('location', { origin: 'https://vod.example.com' });
  return { ms, handlers, setPositionState, setActionHandler };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Media Session 媒体控制集成', () => {
  it('写入片名、集数、站点专辑名与绝对海报 URL，并按条件绑定上下集动作', () => {
    const { ms, handlers } = stubMediaSession();
    const onPlay = vi.fn();
    const onPause = vi.fn();
    const onSeekBy = vi.fn();
    const onSeekTo = vi.fn();
    const onPrev = vi.fn();
    const onNext = vi.fn();

    updateMediaSession(
      {
        title: '三体',
        episodeLabel: '第03集',
        poster: '/api/img/42?w=600',
        hasPrev: false,
        hasNext: true,
      },
      { onPlay, onPause, onSeekBy, onSeekTo, onPrev, onNext },
    );

    expect(ms.metadata?.title).toBe('三体');
    expect(ms.metadata?.artist).toBe('第03集');
    expect(ms.metadata?.album).toBe('VodHub');
    expect(ms.metadata?.artwork).toEqual([{ src: 'https://vod.example.com/api/img/42?w=600' }]);

    expect(handlers.get('previoustrack')).toBeNull();
    expect(typeof handlers.get('nexttrack')).toBe('function');

    handlers.get('play')?.({ action: 'play' });
    handlers.get('pause')?.({ action: 'pause' });
    handlers.get('seekbackward')?.({ action: 'seekbackward', seekOffset: 15 });
    handlers.get('seekforward')?.({ action: 'seekforward' });
    handlers.get('seekto')?.({ action: 'seekto', seekTime: 120 });
    handlers.get('nexttrack')?.({ action: 'nexttrack' });

    expect(onPlay).toHaveBeenCalledOnce();
    expect(onPause).toHaveBeenCalledOnce();
    expect(onSeekBy).toHaveBeenNthCalledWith(1, -15);
    expect(onSeekBy).toHaveBeenNthCalledWith(2, 10);
    expect(onSeekTo).toHaveBeenCalledWith(120);
    expect(onNext).toHaveBeenCalledOnce();
    expect(onPrev).not.toHaveBeenCalled();
  });

  it('无海报时不填充空 artwork，单集电影不展示冗余集数副标题', () => {
    const { ms } = stubMediaSession();

    updateMediaSession(
      { title: '盗梦空间', episodeLabel: '', poster: null, hasPrev: false, hasNext: false },
      { onPlay: vi.fn(), onPause: vi.fn(), onSeekBy: vi.fn(), onSeekTo: vi.fn() },
    );

    expect(ms.metadata?.title).toBe('盗梦空间');
    expect(ms.metadata?.artist).toBe('VodHub');
    expect(ms.metadata?.artwork).toEqual([]);
  });

  it('setMediaSessionPosition 过滤非法时长并将播放位置与倍速钳位到合法范围', () => {
    const { setPositionState } = stubMediaSession();

    setMediaSessionPosition(10, 0, 1);
    setMediaSessionPosition(10, Number.NaN, 1);
    setMediaSessionPosition(10, Number.POSITIVE_INFINITY, 1);
    expect(setPositionState).not.toHaveBeenCalled();

    setMediaSessionPosition(150, 120, 1.5);
    expect(setPositionState).toHaveBeenLastCalledWith({ duration: 120, position: 120, playbackRate: 1.5 });

    setMediaSessionPosition(-5, 120, 0);
    expect(setPositionState).toHaveBeenLastCalledWith({ duration: 120, position: 0, playbackRate: 1 });
  });

  it('setMediaSessionPlaybackState 与 clearMediaSession 正确清理状态与回调', () => {
    const { ms, handlers } = stubMediaSession();
    setMediaSessionPlaybackState(true);
    expect(ms.playbackState).toBe('playing');
    setMediaSessionPlaybackState(false);
    expect(ms.playbackState).toBe('paused');

    clearMediaSession();
    expect(ms.metadata).toBeNull();
    expect(ms.playbackState).toBe('none');
    expect(handlers.get('play')).toBeNull();
    expect(handlers.get('nexttrack')).toBeNull();
  });
});
