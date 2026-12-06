import { api } from '../api.ts';

/** 浏览器推送需要 HTTPS（或 localhost）、Service Worker 和 Push API */
export const pushSupported = () =>
  window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function urlBase64ToUint8Array(base64: string) {
  const padded = base64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob(padded);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function sameKey(a: ArrayBuffer | null | undefined, publicKey: string) {
  if (!a) return false;
  const b = urlBase64ToUint8Array(publicKey);
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

async function registration() {
  // 生产构建启动时就注册了；开发环境在这里按需注册
  return (await navigator.serviceWorker.getRegistration('/')) ?? (await navigator.serviceWorker.register('/sw.js'));
}

/** 这台设备当前的推送订阅地址（没有订阅时为 null） */
export async function currentEndpoint(): Promise<string | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  return sub?.endpoint ?? null;
}

/** 猜一个设备名：“Windows · Chrome” */
export function deviceName() {
  const ua = navigator.userAgent;
  const os = /iPhone|iPad/.test(ua)
    ? 'iOS'
    : /Android/.test(ua)
      ? 'Android'
      : /Mac OS X/.test(ua)
        ? 'macOS'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Linux/.test(ua)
            ? 'Linux'
            : '设备';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : '浏览器';
  return `${os} · ${browser}`;
}

/** 请求通知权限并订阅，把订阅交给服务器保存 */
export async function enableWebPush(publicKey: string) {
  if (!pushSupported()) throw new Error('这个浏览器不支持推送，或当前不是 HTTPS 访问');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('浏览器没有允许通知，请在网站设置里打开通知权限');
  const reg = await registration();
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // 服务器换过密钥：旧订阅不能用了
  if (sub && !sameKey(sub.options.applicationServerKey, publicKey)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey),
  });
  return api.push.subscribeWebPush(sub.toJSON(), deviceName());
}

/** 取消这台设备的订阅 */
export async function disableWebPush() {
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await api.push.unsubscribeWebPush(sub.endpoint).catch(() => {});
  await sub.unsubscribe();
}
