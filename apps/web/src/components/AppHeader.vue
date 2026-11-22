<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api.ts';
import { unread, watchUnread } from '../lib/inbox.ts';
import { isAdmin, me, user } from '../lib/session.ts';

const route = useRoute();
const router = useRouter();
const q = ref('');
watch(
  () => route.query.q,
  (v) => (q.value = typeof v === 'string' ? v : ''),
  { immediate: true },
);

const nav = [
  { to: '/', label: '首页' },
  { to: '/browse/tv', label: '电视剧' },
  { to: '/browse/movie', label: '电影' },
  { to: '/browse/variety', label: '综艺' },
  { to: '/browse/anime', label: '动漫' },
];
/** 隐藏的分类不出现在顶栏（直接打开链接仍然可以看） */
const visibleNav = computed(() => {
  const hidden = user.value?.hiddenCategories ?? [];
  return nav.filter((n) => !hidden.includes(n.to.replace('/browse/', '')));
});

function submit() {
  const v = q.value.trim();
  if (v) void router.push({ name: 'search', query: { q: v } });
}

onMounted(watchUnread);

async function logout() {
  await api.logout().catch(() => {});
  location.assign('/login');
}
</script>

<template>
  <header class="header">
    <div class="container bar">
      <RouterLink to="/" class="logo title-serif" aria-label="VodHub 首页">VodHub</RouterLink>
      <nav class="nav" aria-label="主导航">
        <RouterLink
          v-for="n in visibleNav"
          :key="n.to"
          :to="n.to"
          class="nav-link"
          :class="{ on: n.to === '/' ? route.path === '/' : route.path.startsWith(n.to) }"
        >
          {{ n.label }}
        </RouterLink>
      </nav>
      <form class="search" role="search" @submit.prevent="submit">
        <label class="sr-only" for="global-search">搜索影片</label>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input id="global-search" v-model="q" type="search" placeholder="片名、拼音首字母、演员" autocomplete="off" />
      </form>
      <div class="tools">
        <RouterLink to="/following" class="nav-link" :class="{ on: ['/following', '/favorites', '/stats', '/settings', '/calendar', '/account'].includes(route.path) }">
          我的追剧
          <span v-if="unread" class="dot-count mono" :aria-label="`${unread} 条未读通知`">{{ unread > 99 ? '99+' : unread }}</span>
        </RouterLink>
        <RouterLink to="/history" class="nav-link" :class="{ on: route.path === '/history' }">观看记录</RouterLink>
        <RouterLink v-if="isAdmin" to="/admin" class="nav-link" :class="{ on: route.path.startsWith('/admin') }">管理</RouterLink>
        <template v-if="me?.authRequired && user">
          <RouterLink to="/account" class="nav-link who" :class="{ on: route.path === '/account' }" :title="`账号：${user.username}`">
            <span class="avatar" aria-hidden="true">{{ user.displayName.slice(0, 1).toUpperCase() }}</span>
            <span class="who-name">{{ user.displayName }}</span>
          </RouterLink>
          <button class="nav-link plain" type="button" @click="logout">退出</button>
        </template>
      </div>
    </div>
  </header>
</template>

<style scoped>
.header { position: sticky; top: 0; z-index: 20; background: rgb(14 13 12 / 0.92); backdrop-filter: blur(10px); border-bottom: 1px solid var(--line); }
.bar { display: flex; align-items: center; gap: 22px; min-height: 60px; flex-wrap: wrap; }
.logo { font-size: 22px; color: var(--accent); }
.nav, .tools { display: flex; gap: 4px; flex-wrap: wrap; }
.nav-link { display: inline-flex; align-items: center; min-height: 40px; padding: 0 10px; color: var(--text-2); border-radius: 6px; }
.nav-link.on { color: var(--text); font-weight: 600; }
.dot-count { margin-left: 4px; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 999px; background: var(--accent); color: var(--accent-ink); font-size: 11px; font-weight: 700; line-height: 18px; text-align: center; }
.plain { background: none; border: 0; cursor: pointer; }
.who { gap: 6px; }
.avatar { width: 24px; height: 24px; border-radius: 999px; display: grid; place-items: center; background: var(--surface-2); color: var(--accent); font-size: 12px; font-weight: 700; }
.who-name { max-width: 8em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.search { flex: 1; min-width: 200px; max-width: 360px; display: flex; align-items: center; gap: 8px; padding: 0 12px; height: 38px; border-radius: 999px; background: var(--surface); border: 1px solid var(--line); color: var(--text-3); }
.search:focus-within { border-color: var(--accent); }
.search input { flex: 1; min-width: 0; border: 0; background: none; outline: none; color: var(--text); }
.tools { margin-left: auto; }
@media (max-width: 760px) {
  .bar { gap: 8px; padding-top: 8px; padding-bottom: 8px; }
  .search { order: 3; max-width: none; flex-basis: 100%; }
  .nav { overflow-x: auto; flex-wrap: nowrap; }
  .who-name { display: none; }
}
</style>
