import type { SpeedBook, SpeedSync } from '@vodhub/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

const syncLineSpeedsMock = vi.fn<(book: SpeedBook) => Promise<SpeedSync>>();
const clearLineSpeedsMock = vi.fn<() => Promise<SpeedSync>>();

vi.mock('../src/api.ts', () => ({
  api: {
    account: {
      syncLineSpeeds: (book: SpeedBook) => syncLineSpeedsMock(book),
      clearLineSpeeds: () => clearLineSpeedsMock(),
    },
  },
}));

describe('linePrefs', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-27T12:00:00Z'));
    vi.stubGlobal('localStorage', createMemoryStorage());
    syncLineSpeedsMock.mockReset();
    clearLineSpeedsMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('saves and loads speeds locally without pushing when sync is disabled', async () => {
    const mod = await import('../src/lib/linePrefs.ts');
    expect(mod.syncEnabled()).toBe(false);
    mod.saveSpeed('1:d', 1_000_000, 0.7);
    const book = mod.loadSpeeds();
    expect(book['1:d']?.bps).toBe(1_000_000);

    await vi.advanceTimersByTimeAsync(25_000);
    expect(syncLineSpeedsMock).not.toHaveBeenCalled();
  });

  it('merges server book with concurrent local recordings and respects clearedAt', async () => {
    const mod = await import('../src/lib/linePrefs.ts');
    const t0 = Date.now();
    mod.saveSpeed('1:d', 500_000, 0.7); // recorded at t0

    let resolveSync!: (v: SpeedSync) => void;
    syncLineSpeedsMock.mockImplementationOnce(
      () =>
        new Promise<SpeedSync>((r) => {
          resolveSync = r;
        }),
    );

    const p = mod.setSyncEnabled(true);
    expect(mod.syncEnabled()).toBe(true);
    expect(syncLineSpeedsMock).toHaveBeenCalledTimes(1);

    // Local device records a newer speed while sync request is still inflight
    vi.advanceTimersByTime(1000);
    const t1 = Date.now();
    mod.saveSpeed('2:p', 2_000_000, 0.7);

    // Server replies with another device's record and clearedAt = t0 (dropping 1:d)
    resolveSync({
      book: { '3:d': { bps: 3_000_000, at: t1, n: 2 } },
      clearedAt: t0,
    });

    await expect(p).resolves.toBe(true);
    const merged = mod.loadSpeeds();
    expect(merged['1:d']).toBeUndefined();
    expect(merged['2:p']?.bps).toBe(2_000_000);
    expect(merged['3:d']?.bps).toBe(3_000_000);
  });

  it('debounces pushes after saveSpeed and cancels pending push on clearSpeeds', async () => {
    const mod = await import('../src/lib/linePrefs.ts');
    syncLineSpeedsMock.mockResolvedValue({ book: {}, clearedAt: null });
    clearLineSpeedsMock.mockResolvedValue({ book: {}, clearedAt: Date.now() });

    await mod.setSyncEnabled(true);
    expect(syncLineSpeedsMock).toHaveBeenCalledTimes(1);

    // Multiple saves within 20s window should coalesce into one push
    mod.saveSpeed('1:d', 1_000_000, 0.7);
    await vi.advanceTimersByTimeAsync(10_000);
    mod.saveSpeed('2:d', 1_500_000, 0.7);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(syncLineSpeedsMock).toHaveBeenCalledTimes(1); // timer reset on second save
    await vi.advanceTimersByTimeAsync(6_000);
    expect(syncLineSpeedsMock).toHaveBeenCalledTimes(2);

    // Saving then clearing cancels the pending debounced push
    mod.saveSpeed('3:d', 800_000, 0.7);
    await mod.clearSpeeds();
    expect(clearLineSpeedsMock).toHaveBeenCalledTimes(1);
    expect(mod.loadSpeeds()).toEqual({});

    await vi.advanceTimersByTimeAsync(25_000);
    expect(syncLineSpeedsMock).toHaveBeenCalledTimes(2);
  });

  it('syncIfDue skips pulling within 5 minutes and pulls once due', async () => {
    const mod = await import('../src/lib/linePrefs.ts');
    syncLineSpeedsMock.mockResolvedValue({ book: {}, clearedAt: null });

    await mod.setSyncEnabled(true);
    expect(syncLineSpeedsMock).toHaveBeenCalledTimes(1);

    // Within 5 minutes and clean -> no network call
    vi.advanceTimersByTime(2 * 60_000);
    await expect(mod.syncIfDue()).resolves.toBe(true);
    expect(syncLineSpeedsMock).toHaveBeenCalledTimes(1);

    // Past 5 minutes -> pulls again
    vi.advanceTimersByTime(4 * 60_000);
    await expect(mod.syncIfDue()).resolves.toBe(true);
    expect(syncLineSpeedsMock).toHaveBeenCalledTimes(2);
  });

  it('within resolves early or returns undefined on timeout', async () => {
    const mod = await import('../src/lib/linePrefs.ts');
    await expect(mod.within(Promise.resolve('ok'), 500)).resolves.toBe('ok');

    const slow = new Promise<string>(() => {});
    const raced = mod.within(slow, 500);
    await vi.advanceTimersByTimeAsync(500);
    await expect(raced).resolves.toBeUndefined();
  });
});
