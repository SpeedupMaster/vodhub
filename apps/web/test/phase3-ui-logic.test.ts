import { describe, expect, it, vi } from 'vitest';
import { dateLong, daysBetween, dur, durText, monthDay, weekdayOf } from '../src/lib/duration.ts';
import {
  handlePlayerKeydown,
  isEditableTarget,
  type PlayerShortcutHandlers,
  type ShortcutKeyEvent,
} from '../src/lib/playerShortcuts.ts';
import { stripHtmlText } from '../src/lib/text.ts';
import { ago } from '../src/lib/time.ts';

function makeEvent(
  key: string,
  overrides: Partial<Omit<ShortcutKeyEvent, 'key' | 'preventDefault'>> = {},
): ShortcutKeyEvent & { prevented: boolean } {
  const ev = {
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target: null,
    prevented: false,
    preventDefault() {
      ev.prevented = true;
    },
    ...overrides,
  };
  return ev;
}

function makeHandlers(overrides: Partial<PlayerShortcutHandlers> = {}): PlayerShortcutHandlers {
  return {
    ready: true,
    inIntroWindow: false,
    webFullscreen: false,
    fullscreen: false,
    hasPrev: true,
    hasNext: true,
    onEscape: vi.fn(() => false),
    exitWebFullscreen: vi.fn(),
    skipIntroNow: vi.fn(),
    togglePlay: vi.fn(),
    toggleFullscreen: vi.fn(),
    toggleWebFullscreen: vi.fn(),
    captureScreenshot: vi.fn(),
    toggleMute: vi.fn(),
    onToggleSide: vi.fn(),
    onPrev: vi.fn(),
    onNext: vi.fn(),
    seekBy: vi.fn(),
    stepVolume: vi.fn(),
    ...overrides,
  };
}

describe('playerShortcuts', () => {
  it('detects editable DOM targets cleanly', () => {
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget({ tagName: 'DIV' } as unknown as EventTarget)).toBe(false);
    expect(isEditableTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: 'SELECT' } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)).toBe(true);
  });

  it('ignores events with modifier keys or inside editable controls', () => {
    const h = makeHandlers();
    expect(handlePlayerKeydown(makeEvent('k', { ctrlKey: true }), h)).toBe(false);
    expect(handlePlayerKeydown(makeEvent('k', { metaKey: true }), h)).toBe(false);
    expect(handlePlayerKeydown(makeEvent('k', { altKey: true }), h)).toBe(false);
    expect(handlePlayerKeydown(makeEvent(' ', { target: { tagName: 'INPUT' } as unknown as EventTarget }), h)).toBe(
      false,
    );
    expect(h.togglePlay).not.toHaveBeenCalled();
  });

  it('handles Escape priority (popover first, then webFullscreen) even when not ready', () => {
    const onEscape = vi.fn(() => true);
    const h1 = makeHandlers({ ready: false, webFullscreen: true, onEscape });
    const e1 = makeEvent('Escape');
    expect(handlePlayerKeydown(e1, h1)).toBe(true);
    expect(e1.prevented).toBe(true);
    expect(h1.exitWebFullscreen).not.toHaveBeenCalled();

    const h2 = makeHandlers({ ready: false, webFullscreen: true, onEscape: vi.fn(() => false) });
    const e2 = makeEvent('Escape');
    expect(handlePlayerKeydown(e2, h2)).toBe(true);
    expect(e2.prevented).toBe(true);
    expect(h2.exitWebFullscreen).toHaveBeenCalledTimes(1);
  });

  it('dispatches playback, viewport, episode, seek, and volume shortcuts', () => {
    const h = makeHandlers({ inIntroWindow: true, fullscreen: true });

    expect(handlePlayerKeydown(makeEvent('i'), h)).toBe(true);
    expect(h.skipIntroNow).toHaveBeenCalledTimes(1);

    // Space on button should not hijack button activation
    const btnTarget = { tagName: 'BUTTON' } as unknown as EventTarget;
    expect(handlePlayerKeydown(makeEvent(' ', { target: btnTarget }), h)).toBe(false);
    expect(handlePlayerKeydown(makeEvent('k'), h)).toBe(true);
    expect(h.togglePlay).toHaveBeenCalledTimes(1);

    expect(handlePlayerKeydown(makeEvent('f'), h)).toBe(true);
    expect(h.toggleFullscreen).toHaveBeenCalledTimes(1);
    expect(handlePlayerKeydown(makeEvent('t'), h)).toBe(true);
    expect(h.toggleWebFullscreen).toHaveBeenCalledTimes(1);
    expect(handlePlayerKeydown(makeEvent('s'), h)).toBe(true);
    expect(h.captureScreenshot).toHaveBeenCalledTimes(1);
    expect(handlePlayerKeydown(makeEvent('m'), h)).toBe(true);
    expect(h.toggleMute).toHaveBeenCalledTimes(1);
    expect(handlePlayerKeydown(makeEvent('e'), h)).toBe(true);
    expect(h.onToggleSide).toHaveBeenCalledTimes(1);

    expect(handlePlayerKeydown(makeEvent('N', { shiftKey: true }), h)).toBe(true);
    expect(h.onNext).toHaveBeenCalledTimes(1);
    expect(handlePlayerKeydown(makeEvent('P', { shiftKey: true }), h)).toBe(true);
    expect(h.onPrev).toHaveBeenCalledTimes(1);

    expect(handlePlayerKeydown(makeEvent('ArrowRight'), h)).toBe(true);
    expect(h.seekBy).toHaveBeenLastCalledWith(5);
    expect(handlePlayerKeydown(makeEvent('ArrowLeft', { shiftKey: true }), h)).toBe(true);
    expect(h.seekBy).toHaveBeenLastCalledWith(-15);

    // Slider handles its own left/right arrows
    const slider = { getAttribute: (n: string) => (n === 'role' ? 'slider' : null) } as unknown as EventTarget;
    expect(handlePlayerKeydown(makeEvent('ArrowRight', { target: slider }), h)).toBe(false);

    expect(handlePlayerKeydown(makeEvent('ArrowUp'), h)).toBe(true);
    expect(h.stepVolume).toHaveBeenLastCalledWith(0.1);
    expect(handlePlayerKeydown(makeEvent('ArrowDown'), h)).toBe(true);
    expect(h.stepVolume).toHaveBeenLastCalledWith(-0.1);
  });

  it('suppresses skip-intro shortcut outside intro window and volume arrows outside fullscreen', () => {
    const h = makeHandlers({ inIntroWindow: false, fullscreen: false, webFullscreen: false });
    expect(handlePlayerKeydown(makeEvent('i'), h)).toBe(false);
    expect(handlePlayerKeydown(makeEvent('ArrowUp'), h)).toBe(false);
    expect(h.skipIntroNow).not.toHaveBeenCalled();
    expect(h.stepVolume).not.toHaveBeenCalled();
  });
});

describe('text, time, and duration helpers', () => {
  it('stripHtmlText removes tags and handles empty inputs', () => {
    expect(stripHtmlText(null)).toBe('');
    expect(stripHtmlText(undefined)).toBe('');
    expect(stripHtmlText('<p>第一段<br/><strong>加粗</strong></p>')).toBe('第一段加粗');
  });

  it('ago formats relative timestamps cleanly', () => {
    const now = Date.UTC(2026, 10, 20, 12, 0, 0);
    expect(ago(new Date(now - 20_000).toISOString(), now)).toBe('刚刚');
    expect(ago(new Date(now - 15 * 60_000).toISOString(), now)).toBe('15 分钟前');
    expect(ago(new Date(now - 5 * 3600_000).toISOString(), now)).toBe('5 小时前');
    expect(ago(new Date(now - 30 * 3600_000).toISOString(), now)).toMatch(/^昨天 /);
    expect(ago(new Date(now - 5 * 86400_000).toISOString(), now)).not.toContain('分钟前');
  });

  it('duration and calendar date helpers compute expected labels', () => {
    expect(dur(1800)).toEqual({ n: '30', unit: '分钟' });
    expect(dur(5400)).toEqual({ n: '1.5', unit: '小时' });
    expect(dur(400_000)).toEqual({ n: '111', unit: '小时' });
    expect(durText(3600)).toBe('1.0 小时');
    expect(weekdayOf('2026-11-23')).toBe(0); // Monday
    expect(monthDay('2026-03-09')).toBe('3/9');
    expect(dateLong('2026-11-23')).toBe('11 月 23 日 周一');
    expect(daysBetween('2026-11-20', '2026-11-27')).toBe(7);
  });
});
