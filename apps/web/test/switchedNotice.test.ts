import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, ref } from 'vue';
import { SWITCH_NOTICE_MS, useHlsPlayer } from '../src/composables/useHlsPlayer.ts';

function createPlayer() {
  return useHlsPlayer({
    info: ref(null),
    error: ref(''),
    adFilter: ref(true),
    skipEnabled: ref(true),
    autoNext: ref(true),
    showToast: vi.fn(),
    onCancelCountdown: vi.fn(),
    onStartCountdown: vi.fn(),
    onPrev: vi.fn(),
    onNext: vi.fn(),
  });
}

describe('switchedNotice auto-dismiss and manual close', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('auto-dismisses after SWITCH_NOTICE_MS and resets timer on subsequent notices', () => {
    const scope = effectScope();
    const player = scope.run(createPlayer)!;

    player.showSwitchedNotice('魔都资源较慢，已自动切换至 iKun资源');
    expect(player.switchedNotice.value).toBe('魔都资源较慢，已自动切换至 iKun资源');

    vi.advanceTimersByTime(SWITCH_NOTICE_MS - 1000);
    expect(player.switchedNotice.value).toBe('魔都资源较慢，已自动切换至 iKun资源');

    // A second notice resets the countdown instead of expiring on the first timer
    player.showSwitchedNotice('iKun资源无法播放，已自动切换到 量子资源');
    vi.advanceTimersByTime(2000);
    expect(player.switchedNotice.value).toBe('iKun资源无法播放，已自动切换到 量子资源');

    vi.advanceTimersByTime(SWITCH_NOTICE_MS - 2000);
    expect(player.switchedNotice.value).toBe('');

    scope.stop();
  });

  it('dismisses immediately when manually closed and clears pending timer on scope dispose', () => {
    const scope = effectScope();
    const player = scope.run(createPlayer)!;

    player.showSwitchedNotice('已自动切换线路');
    expect(player.switchedNotice.value).toBe('已自动切换线路');

    player.dismissSwitchedNotice();
    expect(player.switchedNotice.value).toBe('');

    player.showSwitchedNotice('再次切换线路');
    scope.stop();
    vi.advanceTimersByTime(SWITCH_NOTICE_MS * 2);
    // Timer was cleared on dispose rather than firing after unmount
    expect(player.switchedNotice.value).toBe('再次切换线路');
  });
});
