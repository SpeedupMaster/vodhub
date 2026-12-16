import type { NotificationItem, NotificationList } from '@vodhub/shared';
import { ref, watch } from 'vue';
import { api } from '../api.ts';
import { syncAppBadge } from './pwa.ts';

/** 站内信未读数（顶栏角标），页面可见时每 2 分钟刷新一次 */
export const unread = ref(0);
export const inbox = ref<NotificationList | null>(null);
export const inboxLoading = ref(false);
export const inboxError = ref('');

watch(unread, (n) => {
  void syncAppBadge(n);
});

export async function refreshUnread() {
  try {
    unread.value = (await api.unread()).unread;
  } catch {
    // 未登录或网络问题：保持原值
  }
}

export async function loadInbox() {
  inboxLoading.value = true;
  inboxError.value = '';
  try {
    const res = await api.notifications();
    inbox.value = res;
    unread.value = res.unread;
  } catch (e) {
    inboxError.value = (e as Error).message;
  } finally {
    inboxLoading.value = false;
  }
}

export async function markNotificationRead(n: NotificationItem) {
  if (n.readAt) return;
  n.readAt = new Date().toISOString();
  if (inbox.value && inbox.value.unread > 0) {
    inbox.value.unread -= 1;
    unread.value = inbox.value.unread;
  }
  const res = await api.readNotifications([n.id]).catch(() => null);
  if (res) {
    unread.value = res.unread;
    if (inbox.value) inbox.value.unread = res.unread;
  }
}

export async function markAllNotificationsRead() {
  if (!unread.value && !inbox.value?.unread) return;
  const nowIso = new Date().toISOString();
  await api.readAllNotifications();
  if (inbox.value) {
    for (const n of inbox.value.items) n.readAt ??= nowIso;
    inbox.value.unread = 0;
  }
  unread.value = 0;
}

let timer: ReturnType<typeof setInterval> | null = null;
let visHandler: (() => void) | null = null;

export function watchUnread() {
  if (timer) return;
  void refreshUnread();
  timer = setInterval(() => {
    if (document.visibilityState === 'visible') void refreshUnread();
  }, 120_000);
  visHandler = () => {
    if (document.visibilityState === 'visible') void refreshUnread();
  };
  document.addEventListener('visibilitychange', visHandler);
}

export function stopWatchUnread() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (visHandler) {
    document.removeEventListener('visibilitychange', visHandler);
    visHandler = null;
  }
}
