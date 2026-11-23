/**
 * 后台的全局状态：侧边栏角标、定时任务状态、顶栏的熔断提示都来自仪表盘接口。
 * 后台外框挂载时开始轮询，仪表盘页直接复用同一份数据，不重复请求。
 */
import type { AdminDashboard } from '@vodhub/shared';
import { computed, ref } from 'vue';
import { api } from '../api.ts';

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

export type Tone = 'ok' | 'warn' | 'bad';
export interface NavBadge {
  count: number;
  tone: Tone;
}

const SOURCE_KINDS = new Set(['breaker', 'degraded', 'stale', 'categories']);

/** 侧边栏每一项的角标：采集源按“有问题的源”计数，系统按失败的任务和备份提醒计数 */
export const navBadges = computed((): Record<string, NavBadge | null> => {
  const d = adminStatus.value;
  if (!d) return {};
  const srcTodos = d.todos.filter((t) => SOURCE_KINDS.has(t.kind));
  const srcIds = new Set(srcTodos.map((t) => t.sourceId ?? t.href));
  const srcBad = srcTodos.some((t) => t.kind === 'breaker' || t.kind === 'degraded');
  const sys = d.todos.filter((t) => t.kind === 'task' || t.kind === 'backup').length;
  return {
    sources: srcIds.size ? { count: srcIds.size, tone: srcBad ? 'bad' : 'warn' } : null,
    videos: d.pendingMerges ? { count: d.pendingMerges, tone: 'warn' } : null,
    system: sys ? { count: sys, tone: 'bad' } : null,
  };
});

/** 增量采集任务：侧边栏底部显示下次运行时间 */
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
  const min = Math.round((new Date(iso).getTime() - Date.now()) / 60000);
  return min <= 0 ? '即将' : min < 60 ? `${min} 分钟后` : min < 1440 ? `${Math.round(min / 60)} 小时后` : `${Math.round(min / 1440)} 天后`;
};
