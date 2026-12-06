import type { AuthMe, SessionUser } from '@vodhub/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, isAbortError } from '../src/api.ts';
import { formatClockInZone, utcOffsetLabel } from '../src/lib/accountSettings.ts';
import { loadMe, me, setUser } from '../src/lib/session.ts';
import { storageGet, storageRemove, storageSet } from '../src/lib/storage.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  me.value = null;
});

describe('Phase 2 前端韧性：storage 兜底、非 JSON 响应、loadMe 竞态与 Intl 缓存', () => {
  it('storageGet/Set/Remove 在存储不可用或抛出异常时静默降级不崩溃', () => {
    const broken = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    };
    vi.stubGlobal('window', { localStorage: broken, sessionStorage: broken });

    expect(storageGet('k')).toBeNull();
    expect(() => storageSet('k', 'v')).not.toThrow();
    expect(() => storageRemove('k')).not.toThrow();
    expect(storageGet('k', 'session')).toBeNull();
    expect(() => storageSet('k', 'v', 'session')).not.toThrow();
  });

  it('api 请求遇到网关返回 HTML（非 JSON）时抛出 ApiError 而非 SyntaxError', async () => {
    vi.stubGlobal('location', { pathname: '/', search: '', assign: vi.fn() });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('<html><body>502 Bad Gateway</body></html>', {
          status: 502,
          headers: { 'content-type': 'text/html' },
        }),
      ),
    );

    await expect(api.categories()).rejects.toSatisfy(
      (err: unknown) => err instanceof ApiError && err.status === 502 && err.message.includes('502'),
    );
    expect(isAbortError(new DOMException('aborted', 'AbortError'))).toBe(true);
    expect(isAbortError(new ApiError(500, 'err'))).toBe(false);
  });

  it('loadMe(true) 与 setUser() 并发竞态时，晚返回的旧请求不会覆盖新状态', async () => {
    const makeUser = (displayName: string): SessionUser => ({
      key: 'owner',
      username: 'owner',
      displayName,
      role: 'admin',
      owner: true,
      hasPassword: true,
      twoFactor: false,
      timezone: 'Asia/Shanghai',
      timezoneSet: false,
      hiddenCategories: [],
    });
    const makeAuth = (displayName: string): AuthMe => ({
      authenticated: true,
      authRequired: true,
      recovery: false,
      registrationOpen: false,
      user: makeUser(displayName),
    });

    let resolveFirst!: (v: AuthMe) => void;
    let resolveSecond!: (v: AuthMe) => void;
    const spy = vi
      .spyOn(api, 'me')
      .mockImplementationOnce(() => new Promise<AuthMe>((r) => (resolveFirst = r)))
      .mockImplementationOnce(() => new Promise<AuthMe>((r) => (resolveSecond = r)));

    const p1 = loadMe(true);
    const p2 = loadMe(true);

    // 较新的请求先返回
    resolveSecond(makeAuth('最新名称'));
    await p2;
    expect(me.value?.user?.displayName).toBe('最新名称');

    // 较旧的请求晚返回，不应覆盖 me.value
    resolveFirst(makeAuth('过期名称'));
    await p1;
    expect(me.value?.user?.displayName).toBe('最新名称');

    // setUser 乐观更新也不会被尚未完成的旧 loadMe 覆盖
    let resolveThird!: (v: AuthMe) => void;
    spy.mockImplementationOnce(() => new Promise<AuthMe>((r) => (resolveThird = r)));
    const p3 = loadMe(true);
    setUser(makeUser('本地刚保存'));
    expect(me.value?.user?.displayName).toBe('本地刚保存');
    resolveThird(makeAuth('服务端旧快照'));
    await p3;
    expect(me.value?.user?.displayName).toBe('本地刚保存');
  });

  it('utcOffsetLabel 与 formatClockInZone 缓存 Intl.DateTimeFormat 后结果保持准确', () => {
    const t = new Date(Date.UTC(2026, 10, 22, 12, 30));
    expect(utcOffsetLabel('Asia/Shanghai', t)).toBe('UTC+8');
    expect(utcOffsetLabel('Asia/Shanghai', t)).toBe('UTC+8');
    expect(utcOffsetLabel('UTC', t)).toBe('UTC+0');
    expect(formatClockInZone('Asia/Shanghai', t)).toBe('11-22 20:30');
    expect(formatClockInZone('Asia/Shanghai', t)).toBe('11-22 20:30');
    expect(utcOffsetLabel('Invalid/Zone', t)).toBe('');
  });
});
