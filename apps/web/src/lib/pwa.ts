import { computed, ref } from 'vue';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export type IosBrowserKind = 'safari' | 'other-ios' | 'none';
export type InstallOutcome = 'accepted' | 'dismissed' | 'ios-guide' | 'unavailable';

interface StandaloneEnv {
  matchMedia?: (query: string) => { matches: boolean };
  navigator?: Partial<Navigator> & { standalone?: boolean };
}

interface BadgeNavigator {
  setAppBadge?: (contents?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
}

const UPDATE_CHECK_MIN_INTERVAL_MS = 30 * 60 * 1000;

export const isStandalone = ref(false);
export const iosBrowser = ref<IosBrowserKind>('none');
export const isOnline = ref(true);
export const justReconnected = ref(false);
export const updateAvailable = ref(false);
export const iosGuideOpen = ref(false);

const deferredPrompt = ref<BeforeInstallPromptEvent | null>(null);
const appInstalled = ref(false);

export const canPromptInstall = computed(
  () => !isStandalone.value && !appInstalled.value && deferredPrompt.value !== null,
);
export const canShowIosInstall = computed(
  () => !isStandalone.value && !appInstalled.value && iosBrowser.value !== 'none' && deferredPrompt.value === null,
);
export const canInstall = computed(() => canPromptInstall.value || canShowIosInstall.value);

let initialized = false;
let waitingWorker: ServiceWorker | null = null;
let reloadingForUpdate = false;
let lastUpdateCheckAt = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let cleanupListeners: Array<() => void> = [];

/** 检测当前页面是否运行在已安装的独立窗口模式（含 iOS 主屏幕） */
export function isStandaloneMode(env: StandaloneEnv = typeof window !== 'undefined' ? window : {}): boolean {
  if (env.navigator?.standalone === true) return true;
  if (typeof env.matchMedia === 'function') {
    if (env.matchMedia('(display-mode: standalone)').matches) return true;
    if (env.matchMedia('(display-mode: minimal-ui)').matches) return true;
  }
  return false;
}

/** 识别 iOS / iPadOS 浏览器环境（区分 Safari 与内置第三方浏览器） */
export function detectIosBrowser(ua: string, maxTouchPoints = 0): IosBrowserKind {
  const isIosDevice = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1);
  if (!isIosDevice) return 'none';
  // iOS 上 Chrome / Firefox / Edge / Opera / 微信 / QQ 等均不支持直接添加到主屏幕
  if (/CriOS|FxiOS|EdgiOS|OPiOS|MicroMessenger|QQ\//i.test(ua)) return 'other-ios';
  return /Safari/i.test(ua) ? 'safari' : 'other-ios';
}

/** 同步系统应用图标角标（支持 Badging API 的已安装 PWA） */
export async function syncAppBadge(count: number): Promise<void> {
  const nav = (typeof navigator !== 'undefined' ? navigator : undefined) as BadgeNavigator | undefined;
  if (!nav) return;
  try {
    if (count > 0 && typeof nav.setAppBadge === 'function') {
      await nav.setAppBadge(Math.floor(count));
    } else if (count <= 0 && typeof nav.clearAppBadge === 'function') {
      await nav.clearAppBadge();
    }
  } catch {
    // 浏览器策略不允许或未安装时静默忽略
  }
}

export function openInstallGuide(open = true): void {
  iosGuideOpen.value = open;
}

export async function triggerInstall(): Promise<InstallOutcome> {
  const evt = deferredPrompt.value;
  if (evt) {
    try {
      await evt.prompt();
      const choice = await evt.userChoice;
      if (choice.outcome === 'accepted') {
        deferredPrompt.value = null;
        return 'accepted';
      }
      return 'dismissed';
    } catch {
      deferredPrompt.value = null;
      return 'unavailable';
    }
  }
  if (canShowIosInstall.value) {
    iosGuideOpen.value = true;
    return 'ios-guide';
  }
  return 'unavailable';
}

export function dismissUpdate(): void {
  updateAvailable.value = false;
}

export function applyUpdate(): void {
  updateAvailable.value = false;
  if (waitingWorker) {
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
  }
}

function attachRegistration(reg: ServiceWorkerRegistration): void {
  const markWaiting = (worker: ServiceWorker | null) => {
    if (!worker) return;
    waitingWorker = worker;
    updateAvailable.value = true;
  };

  if (reg.waiting && navigator.serviceWorker.controller) {
    markWaiting(reg.waiting);
  }

  const onUpdateFound = () => {
    const installing = reg.installing;
    if (!installing) {
      if (reg.waiting && navigator.serviceWorker.controller) markWaiting(reg.waiting);
      return;
    }
    const onStateChange = () => {
      if (installing.state === 'installed' && navigator.serviceWorker.controller) {
        markWaiting(reg.waiting ?? installing);
      }
    };
    installing.addEventListener('statechange', onStateChange);
  };
  reg.addEventListener('updatefound', onUpdateFound);
  cleanupListeners.push(() => reg.removeEventListener('updatefound', onUpdateFound));

  // 标签页回到前台且距离上次检查超过 30 分钟时，静默检查一次新版本
  const onVisible = () => {
    if (document.visibilityState !== 'visible') return;
    const now = Date.now();
    if (now - lastUpdateCheckAt < UPDATE_CHECK_MIN_INTERVAL_MS) return;
    lastUpdateCheckAt = now;
    void reg.update().catch(() => {});
  };
  document.addEventListener('visibilitychange', onVisible);
  cleanupListeners.push(() => document.removeEventListener('visibilitychange', onVisible));
}

export interface InitPwaOptions {
  /** 是否注册 Service Worker（默认仅生产构建启用，避免开发时缓存干扰热更新） */
  registerSw?: boolean;
}

/** 初始化 PWA 生命周期监听（安装提示、独立模式、在线状态、SW 注册与平滑更新） */
export function initPwa(opts: InitPwaOptions = {}): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  isStandalone.value = isStandaloneMode(window);
  iosBrowser.value = nav ? detectIosBrowser(nav.userAgent, nav.maxTouchPoints ?? 0) : 'none';
  isOnline.value = nav?.onLine !== false;

  const onBeforeInstallPrompt = (e: Event) => {
    e.preventDefault();
    deferredPrompt.value = e as BeforeInstallPromptEvent;
  };
  const onAppInstalled = () => {
    appInstalled.value = true;
    deferredPrompt.value = null;
    iosGuideOpen.value = false;
  };
  const onOnline = () => {
    const wasOffline = !isOnline.value;
    isOnline.value = true;
    if (wasOffline) {
      justReconnected.value = true;
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        justReconnected.value = false;
      }, 3200);
    }
  };
  const onOffline = () => {
    clearTimeout(reconnectTimer);
    justReconnected.value = false;
    isOnline.value = false;
  };

  window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
  window.addEventListener('appinstalled', onAppInstalled);
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  cleanupListeners.push(() => {
    window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.removeEventListener('appinstalled', onAppInstalled);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
  });

  if (typeof window.matchMedia === 'function') {
    const mq = window.matchMedia('(display-mode: standalone)');
    const onDisplayChange = () => {
      isStandalone.value = isStandaloneMode(window);
    };
    mq.addEventListener?.('change', onDisplayChange);
    cleanupListeners.push(() => mq.removeEventListener?.('change', onDisplayChange));
  }

  const shouldRegisterSw = opts.registerSw ?? import.meta.env.PROD;
  if (shouldRegisterSw && nav && 'serviceWorker' in nav) {
    const onControllerChange = () => {
      if (reloadingForUpdate) return;
      reloadingForUpdate = true;
      location.reload();
    };
    nav.serviceWorker.addEventListener('controllerchange', onControllerChange);
    cleanupListeners.push(() => nav.serviceWorker.removeEventListener('controllerchange', onControllerChange));

    lastUpdateCheckAt = Date.now();
    void nav.serviceWorker
      .register('/sw.js')
      .then((reg) => attachRegistration(reg))
      .catch(() => {});
  }
}

/** 仅用于单测重置模块状态 */
export function resetPwaForTest(): void {
  for (const fn of cleanupListeners) fn();
  cleanupListeners = [];
  clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
  initialized = false;
  waitingWorker = null;
  reloadingForUpdate = false;
  lastUpdateCheckAt = 0;
  isStandalone.value = false;
  iosBrowser.value = 'none';
  isOnline.value = true;
  justReconnected.value = false;
  updateAvailable.value = false;
  iosGuideOpen.value = false;
  deferredPrompt.value = null;
  appInstalled.value = false;
}
