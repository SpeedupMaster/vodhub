import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyUpdate,
  canInstall,
  canPromptInstall,
  canShowIosInstall,
  detectIosBrowser,
  dismissUpdate,
  initPwa,
  iosGuideOpen,
  isOnline,
  isStandalone,
  isStandaloneMode,
  openInstallGuide,
  resetPwaForTest,
  syncAppBadge,
  triggerInstall,
  updateAvailable,
} from '../src/lib/pwa.ts';

class FakeEventTarget {
  private map = new Map<string, Set<(...args: unknown[]) => void>>();

  addEventListener(type: string, fn: (...args: unknown[]) => void) {
    let set = this.map.get(type);
    if (!set) {
      set = new Set();
      this.map.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (...args: unknown[]) => void) {
    this.map.get(type)?.delete(fn);
  }

  dispatch(type: string, event: unknown = {}) {
    for (const fn of [...(this.map.get(type) ?? [])]) fn(event);
  }
}

afterEach(() => {
  resetPwaForTest();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('PWA 平台与安装环境检测', () => {
  it('isStandaloneMode 正确识别 standalone / minimal-ui / iOS navigator.standalone', () => {
    const mm = (matched: string) => (q: string) => ({ matches: q === matched });

    expect(isStandaloneMode({ matchMedia: mm('(display-mode: standalone)'), navigator: {} })).toBe(true);
    expect(isStandaloneMode({ matchMedia: mm('(display-mode: minimal-ui)'), navigator: {} })).toBe(true);
    expect(isStandaloneMode({ matchMedia: mm('none'), navigator: { standalone: true } })).toBe(true);
    expect(isStandaloneMode({ matchMedia: mm('none'), navigator: { standalone: false } })).toBe(false);
    expect(isStandaloneMode({ navigator: {} })).toBe(false);
  });

  it('detectIosBrowser 区分 iOS Safari、iPadOS 桌面 UA、iOS 第三方浏览器与非 iOS', () => {
    const cases: Array<{ name: string; ua: string; touch: number; want: ReturnType<typeof detectIosBrowser> }> = [
      {
        name: 'iPhone Safari',
        ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
        touch: 5,
        want: 'safari',
      },
      {
        name: 'iPadOS 桌面模式 Safari',
        ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
        touch: 5,
        want: 'safari',
      },
      {
        name: 'iPhone Chrome (CriOS)',
        ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1',
        touch: 5,
        want: 'other-ios',
      },
      {
        name: 'macOS Safari (无触控点)',
        ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
        touch: 0,
        want: 'none',
      },
      {
        name: 'Android Chrome',
        ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
        touch: 5,
        want: 'none',
      },
    ];

    for (const c of cases) {
      expect(detectIosBrowser(c.ua, c.touch), c.name).toBe(c.want);
    }
  });
});

describe('PWA 安装、更新与在线状态生命周期', () => {
  function setupBrowserEnv(
    opts: {
      ua?: string;
      touch?: number;
      standalone?: boolean;
      online?: boolean;
      hasController?: boolean;
      waitingWorker?: { postMessage: ReturnType<typeof vi.fn> } | null;
    } = {},
  ) {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const swTarget = new FakeEventTarget();
    const regTarget = new FakeEventTarget();

    const reload = vi.fn();
    const update = vi.fn().mockResolvedValue(undefined);
    const reg = {
      waiting: opts.waitingWorker ?? null,
      installing: null as (FakeEventTarget & { state: string; postMessage: ReturnType<typeof vi.fn> }) | null,
      update,
      addEventListener: regTarget.addEventListener.bind(regTarget),
      removeEventListener: regTarget.removeEventListener.bind(regTarget),
    };
    const register = vi.fn().mockResolvedValue(reg);

    const swContainer = {
      controller: opts.hasController ? {} : null,
      register,
      addEventListener: swTarget.addEventListener.bind(swTarget),
      removeEventListener: swTarget.removeEventListener.bind(swTarget),
    };

    const nav = {
      userAgent:
        opts.ua ??
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
      maxTouchPoints: opts.touch ?? 0,
      onLine: opts.online ?? true,
      standalone: false,
      serviceWorker: swContainer,
    };

    const win = {
      addEventListener: winTarget.addEventListener.bind(winTarget),
      removeEventListener: winTarget.removeEventListener.bind(winTarget),
      matchMedia: (q: string) => ({
        matches: Boolean(opts.standalone) && q.includes('standalone'),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
      location: { reload },
      navigator: nav,
    };

    const doc = {
      visibilityState: 'visible',
      addEventListener: docTarget.addEventListener.bind(docTarget),
      removeEventListener: docTarget.removeEventListener.bind(docTarget),
    };

    vi.stubGlobal('window', win);
    vi.stubGlobal('navigator', nav);
    vi.stubGlobal('document', doc);
    vi.stubGlobal('location', win.location);

    return { winTarget, docTarget, swTarget, regTarget, reg, register, reload, update, nav };
  }

  it('捕获 beforeinstallprompt 并支持触发安装与 appinstalled 状态清理', async () => {
    const env = setupBrowserEnv();
    initPwa({ registerSw: false });

    expect(canPromptInstall.value).toBe(false);
    expect(canInstall.value).toBe(false);

    const preventDefault = vi.fn();
    const prompt = vi.fn().mockResolvedValue(undefined);
    const userChoice = Promise.resolve({ outcome: 'accepted' as const, platform: 'web' });
    env.winTarget.dispatch('beforeinstallprompt', { preventDefault, prompt, userChoice });

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(canPromptInstall.value).toBe(true);
    expect(canInstall.value).toBe(true);

    const outcome = await triggerInstall();
    expect(prompt).toHaveBeenCalledOnce();
    expect(outcome).toBe('accepted');
    expect(canPromptInstall.value).toBe(false);

    // 浏览器随后派发 appinstalled 后标记为已安装
    env.winTarget.dispatch('appinstalled');
    expect(isStandalone.value).toBe(false);
    expect(canInstall.value).toBe(false);
  });

  it('用户取消安装弹窗时保留 deferredPrompt 以便再次点击安装', async () => {
    const env = setupBrowserEnv();
    initPwa({ registerSw: false });

    const prompt = vi.fn().mockResolvedValue(undefined);
    const userChoice = Promise.resolve({ outcome: 'dismissed' as const, platform: 'web' });
    env.winTarget.dispatch('beforeinstallprompt', { preventDefault: vi.fn(), prompt, userChoice });

    const outcome = await triggerInstall();
    expect(outcome).toBe('dismissed');
    expect(canPromptInstall.value).toBe(true);
  });

  it('iOS Safari 非独立模式下展示添加指引，triggerInstall 打开指引弹窗', async () => {
    setupBrowserEnv({
      ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      touch: 5,
      standalone: false,
    });
    initPwa({ registerSw: false });

    expect(canShowIosInstall.value).toBe(true);
    expect(canInstall.value).toBe(true);
    expect(iosGuideOpen.value).toBe(false);

    const outcome = await triggerInstall();
    expect(outcome).toBe('ios-guide');
    expect(iosGuideOpen.value).toBe(true);

    openInstallGuide(false);
    expect(iosGuideOpen.value).toBe(false);
  });

  it('注册 SW 后，有旧 controller 且新 worker 进入 installed 时提示更新；点击刷新发送 SKIP_WAITING 并在 controllerchange 时重载一次', async () => {
    const env = setupBrowserEnv({ hasController: true });
    initPwa({ registerSw: true });
    await Promise.resolve();

    expect(env.register).toHaveBeenCalledWith('/sw.js');
    expect(updateAvailable.value).toBe(false);

    const postMessage = vi.fn();
    const installing = Object.assign(new FakeEventTarget(), { state: 'installing', postMessage });
    env.reg.installing = installing;
    env.regTarget.dispatch('updatefound');

    installing.state = 'installed';
    installing.dispatch('statechange');

    expect(updateAvailable.value).toBe(true);

    // 暂不更新可隐藏提示
    dismissUpdate();
    expect(updateAvailable.value).toBe(false);

    // 再次发现 waiting worker 时重新可应用更新
    env.reg.waiting = { postMessage };
    env.regTarget.dispatch('updatefound');
    installing.dispatch('statechange');
    expect(updateAvailable.value).toBe(true);

    applyUpdate();
    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });

    // 多次 controllerchange 也只触发一次 reload
    env.swTarget.dispatch('controllerchange');
    env.swTarget.dispatch('controllerchange');
    expect(env.reload).toHaveBeenCalledTimes(1);
  });

  it('首次安装 SW（无现有 controller）进入 installed 时不弹出更新提示', async () => {
    const env = setupBrowserEnv({ hasController: false });
    initPwa({ registerSw: true });
    await Promise.resolve();

    const installing = Object.assign(new FakeEventTarget(), { state: 'installing', postMessage: vi.fn() });
    env.reg.installing = installing;
    env.regTarget.dispatch('updatefound');
    installing.state = 'installed';
    installing.dispatch('statechange');

    expect(updateAvailable.value).toBe(false);
  });

  it('监听浏览器 offline / online 事件实时更新 isOnline', () => {
    const env = setupBrowserEnv({ online: true });
    initPwa({ registerSw: false });

    expect(isOnline.value).toBe(true);
    env.winTarget.dispatch('offline');
    expect(isOnline.value).toBe(false);
    env.winTarget.dispatch('online');
    expect(isOnline.value).toBe(true);
  });
});

describe('App Badging API 同步', () => {
  it('未读数大于 0 调用 setAppBadge，为 0 或负数调用 clearAppBadge，且异常不向外抛出', async () => {
    const setAppBadge = vi.fn().mockResolvedValue(undefined);
    const clearAppBadge = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { setAppBadge, clearAppBadge });

    await syncAppBadge(3);
    expect(setAppBadge).toHaveBeenCalledWith(3);

    await syncAppBadge(0);
    expect(clearAppBadge).toHaveBeenCalledTimes(1);

    await syncAppBadge(-2);
    expect(clearAppBadge).toHaveBeenCalledTimes(2);

    setAppBadge.mockRejectedValueOnce(new Error('NotAllowedError'));
    await expect(syncAppBadge(5)).resolves.toBeUndefined();
  });
});
