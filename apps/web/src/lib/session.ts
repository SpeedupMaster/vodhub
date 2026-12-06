import type { AuthMe, SessionUser } from '@vodhub/shared';
import { computed, ref } from 'vue';
import { api } from '../api.ts';

/** 当前登录状态（路由守卫第一次加载，账号页修改后刷新） */
export const me = ref<AuthMe | null>(null);
export const user = computed<SessionUser | null>(() => me.value?.user ?? null);
export const isAdmin = computed(() => user.value?.role === 'admin');

let pending: Promise<AuthMe> | null = null;
let seq = 0;

export function loadMe(force = false): Promise<AuthMe> {
  if (me.value && !force) return Promise.resolve(me.value);
  if (!pending || force) {
    const mySeq = ++seq;
    const req = api.me().then(
      (r) => {
        if (mySeq === seq) {
          me.value = r;
          pending = null;
        }
        return r;
      },
      (err) => {
        if (mySeq === seq) pending = null;
        throw err;
      },
    );
    pending = req;
    return req;
  }
  return pending;
}

export function setUser(u: SessionUser) {
  seq++;
  pending = null;
  if (me.value) me.value = { ...me.value, user: u };
}

/** 浏览器的时区 */
export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
