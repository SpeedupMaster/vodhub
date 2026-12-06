<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';

/** “我的”各页面顶部的标签导航 */
defineProps<{ followCount?: number | null }>();
const route = useRoute();
const navEl = ref<HTMLElement | null>(null);
const active = (to: string) => route.path === to || route.path.startsWith(`${to}/`);

function revealActive() {
  void nextTick().then(() => {
    const cur = navEl.value?.querySelector<HTMLElement>('.tab.on');
    cur?.scrollIntoView({ inline: 'center', block: 'nearest' });
  });
}

onMounted(revealActive);
watch(() => route.path, revealActive);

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
  <nav ref="navEl" class="tabs" aria-label="我的">
    <RouterLink
      v-for="t in TABS"
      :key="t.to"
      :to="t.to"
      class="tab"
      :class="{ on: active(t.to) }"
      :aria-current="active(t.to) ? 'page' : undefined"
    >
      {{ t.label }}
      <span v-if="t.to === '/following' && followCount != null" class="mono cnt">{{ followCount }}</span>
    </RouterLink>
  </nav>
</template>

<style scoped>
.tabs {
  display: inline-flex;
  gap: 3px;
  padding: 4px;
  border-radius: 12px;
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--rim);
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
}
.tab {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 14px;
  border-radius: 8px;
  color: var(--text-2);
  font-size: 13.5px;
  white-space: nowrap;
  transition: color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease);
}
.tab:hover { color: var(--text); background: rgb(var(--ink-rgb) / 0.045); }
.tab.on {
  background: var(--surface-3);
  color: var(--accent-text);
  font-weight: 600;
  box-shadow: var(--rim);
}
.cnt { font-size: 12px; opacity: 0.85; }
</style>
