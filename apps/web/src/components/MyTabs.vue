<script setup lang="ts">
import { useRoute } from 'vue-router';

/** “我的”各页面顶部的标签导航 */
defineProps<{ followCount?: number | null }>();
const route = useRoute();
const active = (to: string) => route.path === to || route.path.startsWith(`${to}/`);

const TABS = [
  { to: '/following', label: '追剧' },
  { to: '/favorites', label: '收藏' },
  { to: '/calendar', label: '更新日历' },
  { to: '/stats', label: '观看统计' },
  { to: '/settings', label: '推送设置' },
  { to: '/account', label: '账号' },
];
</script>

<template>
  <nav class="tabs" aria-label="我的">
    <RouterLink
      v-for="t in TABS"
      :key="t.to"
      :to="t.to"
      class="tab"
      :class="{ on: active(t.to) }"
      :aria-current="active(t.to) ? 'page' : undefined"
    >
      {{ t.label }}
      <span v-if="t.to === '/following' && followCount != null" class="mono">{{ followCount }}</span>
    </RouterLink>
  </nav>
</template>

<style scoped>
.tabs { display: flex; gap: 4px; flex-wrap: wrap; }
.tab { display: inline-flex; align-items: center; gap: 6px; min-height: 40px; padding: 0 14px; border-radius: 999px; color: var(--text-2); }
.tab:hover { color: var(--text); }
.tab.on { background: var(--surface-2); color: var(--accent); }
</style>
