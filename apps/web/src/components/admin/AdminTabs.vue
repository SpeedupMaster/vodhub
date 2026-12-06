<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { navBadges } from '../../lib/adminStatus.ts';

/** 管理中心顶部胶囊导航：与 MyTabs.vue 1:1 视觉同构 */
const route = useRoute();
const navEl = ref<HTMLElement | null>(null);

interface AdminTab {
  to: string;
  name: string;
  label: string;
  badgeKey?: 'overview' | 'sources' | 'videos' | 'system';
}

const TABS: AdminTab[] = [
  { to: '/admin', name: 'admin-dashboard', label: '概览', badgeKey: 'overview' },
  { to: '/admin/sources', name: 'admin-sources', label: '采集源', badgeKey: 'sources' },
  { to: '/admin/videos', name: 'admin-videos', label: '影片', badgeKey: 'videos' },
  { to: '/admin/ad-rules', name: 'admin-ad-rules', label: '去广告' },
  { to: '/admin/users', name: 'admin-users', label: '用户' },
  { to: '/admin/system', name: 'admin-system', label: '系统', badgeKey: 'system' },
];

function revealActive() {
  void nextTick().then(() => {
    const cur = navEl.value?.querySelector<HTMLElement>('.tab.on');
    cur?.scrollIntoView({ inline: 'center', block: 'nearest' });
  });
}

onMounted(revealActive);
watch(() => route.name, revealActive);
</script>

<template>
  <nav ref="navEl" class="tabs" aria-label="管理栏目">
    <RouterLink
      v-for="t in TABS"
      :key="t.to"
      :to="t.to"
      class="tab"
      :class="{ on: route.name === t.name }"
      :aria-current="route.name === t.name ? 'page' : undefined"
    >
      {{ t.label }}
      <span v-if="t.badgeKey && navBadges[t.badgeKey]" class="tbadge mono" :class="navBadges[t.badgeKey]!.tone">
        {{ navBadges[t.badgeKey]!.count }}
      </span>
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
.tab:hover {
  color: var(--text);
  background: rgb(var(--ink-rgb) / 0.045);
}
.tab.on {
  background: var(--surface-3);
  color: var(--accent-text);
  font-weight: 600;
  box-shadow: var(--rim);
}
.tbadge {
  font-size: 11px;
  font-weight: 700;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.tbadge.bad {
  background: var(--bad-soft);
  color: var(--bad-text);
}
.tbadge.warn {
  background: var(--accent-soft);
  color: var(--accent-text);
}
</style>
