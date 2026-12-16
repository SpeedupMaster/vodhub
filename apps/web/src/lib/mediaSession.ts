export interface MediaSessionTrack {
  title: string;
  episodeLabel?: string;
  poster?: string | null;
  hasPrev?: boolean;
  hasNext?: boolean;
}

export interface MediaSessionHandlers {
  onPlay: () => void;
  onPause: () => void;
  onSeekBy: (deltaSec: number) => void;
  onSeekTo: (timeSec: number) => void;
  onPrev?: () => void;
  onNext?: () => void;
}

const DEFAULT_SEEK_OFFSET = 10;
const MANAGED_ACTIONS: MediaSessionAction[] = [
  'play',
  'pause',
  'seekbackward',
  'seekforward',
  'seekto',
  'previoustrack',
  'nexttrack',
];

function getSession(): MediaSession | null {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return null;
  return navigator.mediaSession ?? null;
}

function toAbsoluteUrl(src: string): string {
  try {
    const base = typeof location !== 'undefined' && location.origin ? location.origin : undefined;
    return base ? new URL(src, base).href : src;
  } catch {
    return src;
  }
}

function safeSetAction(ms: MediaSession, action: MediaSessionAction, handler: MediaSessionActionHandler | null): void {
  try {
    ms.setActionHandler(action, handler);
  } catch {
    // 部分浏览器不支持个别 MediaSessionAction，静默降级
  }
}

/** 写入锁屏 / 系统媒体面板元数据与控制回调 */
export function updateMediaSession(track: MediaSessionTrack, handlers: MediaSessionHandlers): void {
  const ms = getSession();
  if (!ms) return;

  if (typeof MediaMetadata !== 'undefined') {
    const artwork: MediaImage[] = track.poster ? [{ src: toAbsoluteUrl(track.poster) }] : [];
    ms.metadata = new MediaMetadata({
      title: track.title,
      artist: track.episodeLabel?.trim() || 'VodHub',
      album: 'VodHub',
      artwork,
    });
  }

  safeSetAction(ms, 'play', () => handlers.onPlay());
  safeSetAction(ms, 'pause', () => handlers.onPause());
  safeSetAction(ms, 'seekbackward', (details) => {
    const offset = details.seekOffset && details.seekOffset > 0 ? details.seekOffset : DEFAULT_SEEK_OFFSET;
    handlers.onSeekBy(-offset);
  });
  safeSetAction(ms, 'seekforward', (details) => {
    const offset = details.seekOffset && details.seekOffset > 0 ? details.seekOffset : DEFAULT_SEEK_OFFSET;
    handlers.onSeekBy(offset);
  });
  safeSetAction(ms, 'seekto', (details) => {
    if (typeof details.seekTime === 'number' && Number.isFinite(details.seekTime)) {
      handlers.onSeekTo(details.seekTime);
    }
  });
  safeSetAction(ms, 'previoustrack', track.hasPrev && handlers.onPrev ? () => handlers.onPrev!() : null);
  safeSetAction(ms, 'nexttrack', track.hasNext && handlers.onNext ? () => handlers.onNext!() : null);
}

/** 同步播放 / 暂停状态到系统媒体面板 */
export function setMediaSessionPlaybackState(playing: boolean): void {
  const ms = getSession();
  if (!ms) return;
  ms.playbackState = playing ? 'playing' : 'paused';
}

/** 同步进度条与倍速到系统媒体面板（过滤直播/无效时长并钳位边界） */
export function setMediaSessionPosition(positionSec: number, durationSec: number, playbackRate = 1): void {
  const ms = getSession();
  if (!ms || typeof ms.setPositionState !== 'function') return;
  if (!Number.isFinite(durationSec) || durationSec <= 0) return;
  const clampedPos = Number.isFinite(positionSec) ? Math.max(0, Math.min(durationSec, positionSec)) : 0;
  const safeRate = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
  try {
    ms.setPositionState({ duration: durationSec, position: clampedPos, playbackRate: safeRate });
  } catch {
    // 某些平台对 positionState 边界敏感，忽略即可
  }
}

/** 离开播放页时清空元数据与所有媒体控制回调 */
export function clearMediaSession(): void {
  const ms = getSession();
  if (!ms) return;
  ms.metadata = null;
  ms.playbackState = 'none';
  for (const action of MANAGED_ACTIONS) safeSetAction(ms, action, null);
}
