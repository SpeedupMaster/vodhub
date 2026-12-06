import { SPEED_TTL_MS } from '@vodhub/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSpeeds, saveSpeed } from '../src/lib/linePrefs.ts';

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

describe('linePrefs', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-27T12:00:00Z'));
    vi.stubGlobal('localStorage', createMemoryStorage());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('saves and loads speeds locally in localStorage', () => {
    saveSpeed('1:d', 1_000_000, 0.7);
    expect(loadSpeeds()['1:d']?.bps).toBe(1_000_000);
  });

  it('prunes expired speed records on load', () => {
    saveSpeed('1:d', 1_000_000, 0.7);
    vi.advanceTimersByTime(SPEED_TTL_MS + 1000);
    expect(loadSpeeds()).toEqual({});
  });
});
