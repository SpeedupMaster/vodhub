/**
 * 后台全局状态：AdminTabs 角标、概览页头定时采集状态与仪表盘共享数据。
 * AdminLayout 挂载时开始轮询，仪表盘页直接复用同一份数据，不重复请求。
 */
import type { AdminDashboard } from '@vodhub/shared';
import { computed, ref } from 'vue';
import { api } from '../api.ts';
import { computeNavBadges, visibleAdminTodos, type BadgeTone, type NavBadge } from './adminHelpers.ts';

export type { BadgeTone as Tone, NavBadge };

export const adminStatus = ref<AdminDashboard | null>(null);
export const adminStatusError = ref('');

let inflight: Promise<void> | null = null;

export function refreshAdminStatus(): Promise<void> {
  inflight ??= api.admin
    .dashboard()
    .then((d) => {
      adminStatus.value = d;
      adminStatusError.value = '';
    })
    .catch((e: Error) => {
      adminStatusError.value = e.message;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export const navBadges = computed(() => computeNavBadges(adminStatus.value));

export const visibleTodoCount = computed(() => (adminStatus.value ? visibleAdminTodos(adminStatus.value.todos).length : 0));

/** 增量采集任务：页头摘要展示下次运行时间 */
export const collectTask = computed(() => adminStatus.value?.tasks.find((t) => t.name === 'collect') ?? null);

export const ago = (iso: string | null) => {
  if (!iso) return '从未';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  if (min < 1440) return `${Math.round(min / 60)} 小时前`;
  return `${Math.round(min / 1440)} 天前`;
};

export const until = (iso: string | null) => {
  if (!iso) return '—';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / -60000);
  return min <= 0 ? '即将' : min < 60 ? `${min} 分钟后` : min < 1440 ? `${Math.round(min / 60)} 小时后` : `${Math.round(min / 1440)} 天后`;
};
