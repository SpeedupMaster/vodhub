<script setup lang="ts">
const links = [
  { to: '/admin', label: '仪表盘', exact: true },
  { to: '/admin/sources', label: '采集源与健康' },
  { to: '/admin/ad-rules', label: '去广告' },
  { to: '/admin/videos', label: '影片管理' },
  { to: '/admin/users', label: '用户' },
  { to: '/admin/system', label: '系统与备份' },
];
</script>

<template>
  <nav class="admin-nav" aria-label="后台">
    <span class="faint tag">后台</span>
    <RouterLink v-for="l in links" :key="l.to" :to="l.to" class="tab" :active-class="l.exact ? '' : 'on'" exact-active-class="on">{{ l.label }}</RouterLink>
  </nav>
</template>

<style scoped>
.admin-nav { display: flex; align-items: center; gap: 4px; margin-bottom: 20px; box-shadow: inset 0 -1px 0 var(--line); overflow-x: auto; overflow-y: hidden; scrollbar-width: none; }
.tag { flex: none; white-space: nowrap; font-size: 12px; margin-right: 8px; letter-spacing: 0.08em; }
.tab { display: inline-flex; align-items: center; min-height: 44px; padding: 0 14px; color: var(--text-2); border-bottom: 2px solid transparent; white-space: nowrap; }
.tab:hover { color: var(--text); }
.tab.on { color: var(--text); border-bottom-color: var(--accent); font-weight: 600; }
</style>
