import type { AuthMe, SessionUser } from '@vodhub/shared';
import { computed, ref } from 'vue';
import { api } from '../api.ts';

/** 当前登录状态（路由守卫第一次加载，账号页修改后刷新） */
export const me = ref<AuthMe | null>(null);
export const user = computed<SessionUser | null>(() => me.value?.user ?? null);
export const isAdmin = computed(() => user.value?.role === 'admin');

let pending: Promise<AuthMe> | null = null;

export function loadMe(force = false): Promise<AuthMe> {
  if (me.value && !force) return Promise.resolve(me.value);
  if (!pending || force) {
    pending = api.me().then(
      (r) => {
        me.value = r;
        pending = null;
        return r;
      },
      (err) => {
        pending = null;
        throw err;
      },
    );
  }
  return pending;
}

export function setUser(u: SessionUser) {
  if (me.value) me.value = { ...me.value, user: u };
}

/** 浏览器的时区 */
export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
