import { ref } from 'vue';
import { api } from '../api.ts';

/** 站内信未读数（顶栏角标），页面可见时每 2 分钟刷新一次 */
export const unread = ref(0);

export async function refreshUnread() {
  try {
    unread.value = (await api.unread()).unread;
  } catch {
    // 未登录或网络问题：保持原值
  }
}

let timer: ReturnType<typeof setInterval> | null = null;

export function watchUnread() {
  if (timer) return;
  void refreshUnread();
  timer = setInterval(() => {
    if (document.visibilityState === 'visible') void refreshUnread();
  }, 120_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refreshUnread();
  });
}
