export interface ShortcutKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  target: EventTarget | null;
  preventDefault(): void;
}

export interface PlayerShortcutHandlers {
  ready: boolean;
  inIntroWindow: boolean;
  webFullscreen: boolean;
  fullscreen: boolean;
  hasPrev: boolean;
  hasNext: boolean;
  onEscape?: () => boolean;
  exitWebFullscreen: () => void;
  skipIntroNow: () => void;
  togglePlay: () => void;
  toggleFullscreen: () => void;
  toggleWebFullscreen: () => void;
  captureScreenshot: () => void;
  toggleMute: () => void;
  onToggleSide?: () => void;
  onPrev: () => void;
  onNext: () => void;
  seekBy: (deltaSec: number) => void;
  stepVolume: (delta: number) => void;
}

interface TargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
}

/** 当前焦点是否在可输入控件内（输入框、文本域、下拉框或 contentEditable） */
export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as TargetLike | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/** 播放器全局键盘快捷键分发；返回 true 表示事件已被消费 */
export function handlePlayerKeydown(e: ShortcutKeyEvent, h: PlayerShortcutHandlers): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  if (isEditableTarget(e.target)) return false;
  const target = e.target as TargetLike | null;
  const tag = target?.tagName?.toUpperCase();

  if (e.key === 'Escape') {
    if (h.onEscape?.()) {
      e.preventDefault();
      return true;
    }
    if (h.webFullscreen) {
      e.preventDefault();
      h.exitWebFullscreen();
      return true;
    }
    return false;
  }

  if (!h.ready) return false;

  const k = e.key.toLowerCase();
  if (k === 'i' && h.inIntroWindow) {
    e.preventDefault();
    h.skipIntroNow();
    return true;
  }
  if (e.key === ' ' || k === 'k') {
    if (e.key === ' ' && (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY')) return false;
    e.preventDefault();
    h.togglePlay();
    return true;
  }
  if (k === 'f') {
    e.preventDefault();
    h.toggleFullscreen();
    return true;
  }
  if (k === 't') {
    e.preventDefault();
    h.toggleWebFullscreen();
    return true;
  }
  if (k === 's') {
    e.preventDefault();
    h.captureScreenshot();
    return true;
  }
  if (k === 'm') {
    e.preventDefault();
    h.toggleMute();
    return true;
  }
  if (k === 'e' && h.onToggleSide) {
    e.preventDefault();
    h.onToggleSide();
    return true;
  }
  if (e.shiftKey && k === 'p' && h.hasPrev) {
    e.preventDefault();
    h.onPrev();
    return true;
  }
  if (e.shiftKey && k === 'n' && h.hasNext) {
    e.preventDefault();
    h.onNext();
    return true;
  }
  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && target?.getAttribute?.('role') !== 'slider') {
    e.preventDefault();
    const step = e.shiftKey ? 15 : 5;
    h.seekBy(e.key === 'ArrowRight' ? step : -step);
    return true;
  }
  if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && (h.webFullscreen || h.fullscreen)) {
    e.preventDefault();
    h.stepVolume(e.key === 'ArrowUp' ? 0.1 : -0.1);
    return true;
  }
  return false;
}
