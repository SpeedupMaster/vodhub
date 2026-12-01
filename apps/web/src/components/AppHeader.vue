<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api.ts';
import { unread, watchUnread } from '../lib/inbox.ts';
import { isAdmin, me, user } from '../lib/session.ts';

defineProps<{
  /** 播放页：平板取消吸顶，手机竖屏隐藏全局顶栏，改由播放器内返回键导航 */
  playRoute?: boolean;
}>();

const route = useRoute();
const router = useRouter();
const q = ref('');
const searchInput = ref<HTMLInputElement | null>(null);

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

const isMyRoute = computed(() =>
  ['/following', '/favorites', '/stats', '/settings', '/calendar', '/account'].some((p) => route.path === p || route.path.startsWith(`${p}/`)),
);

function submit() {
  const v = q.value.trim();
  if (v) void router.push({ name: 'search', query: { q: v } });
}

function clearSearch() {
  q.value = '';
  searchInput.value?.focus();
}

function onGlobalKey(e: KeyboardEvent) {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target as HTMLElement | null;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  e.preventDefault();
  searchInput.value?.focus();
  searchInput.value?.select();
}

onMounted(() => {
  watchUnread();
  window.addEventListener('keydown', onGlobalKey);
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKey);
});

async function logout() {
  await api.logout().catch(() => {});
  location.assign('/login');
}
</script>

<template>
  <header class="header" :class="{ 'play-route': playRoute }">
    <div class="container bar">
      <RouterLink to="/" class="logo" aria-label="VodHub 首页">
        <span class="logo-mark" aria-hidden="true">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z" /></svg>
        </span>
        <span class="logo-text title-serif">VodHub</span>
      </RouterLink>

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
        <svg class="search-ico" aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          id="global-search"
          ref="searchInput"
          v-model="q"
          type="search"
          placeholder="片名、拼音首字母、演员"
          autocomplete="off"
        />
        <button v-if="q" type="button" class="clear-btn" aria-label="清空搜索" @click="clearSearch">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
        <kbd v-else class="search-kbd" aria-hidden="true">/</kbd>
      </form>

      <div class="tools">
        <RouterLink to="/following" class="nav-link" :class="{ on: isMyRoute }">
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
.header {
  position: sticky;
  top: 0;
  z-index: 30;
  background: rgb(12 11 10 / 0.84);
  backdrop-filter: blur(16px) saturate(1.2);
  -webkit-backdrop-filter: blur(16px) saturate(1.2);
  border-bottom: 1px solid var(--line-soft);
}
.bar {
  display: flex;
  align-items: center;
  gap: 20px;
  min-height: 62px;
  flex-wrap: wrap;
}
.logo {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  color: var(--text);
  transition: opacity var(--t-fast) var(--ease);
}
.logo:hover { color: var(--text); opacity: 0.92; }
.logo-mark {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: var(--accent);
  color: var(--accent-ink);
  display: grid;
  place-items: center;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.25), 0 2px 8px rgb(242 166 59 / 0.25);
  transition: transform var(--t-fast) var(--ease);
}
.logo:hover .logo-mark { transform: scale(1.05); }
.logo-text { font-size: 20px; color: var(--text); letter-spacing: -0.015em; }

.nav, .tools { display: flex; align-items: center; gap: 2px; flex-wrap: wrap; }
.nav-link {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  padding: 0 11px;
  color: var(--text-2);
  border-radius: var(--r-sm);
  font-size: 14px;
  transition: color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease);
}
.nav-link:hover { color: var(--text); background: rgb(244 239 230 / 0.055); }
.nav-link.on { color: var(--text); font-weight: 600; background: rgb(244 239 230 / 0.075); }
.nav-link.on::after {
  content: '';
  position: absolute;
  left: 11px;
  right: 11px;
  bottom: 2px;
  height: 2px;
  border-radius: 99px;
  background: var(--accent);
}

.dot-count {
  margin-left: 5px;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--accent);
  color: var(--accent-ink);
  font-size: 11px;
  font-weight: 700;
  line-height: 18px;
  text-align: center;
}
.plain { background: none; border: 0; cursor: pointer; }
.who { gap: 7px; }
.avatar {
  width: 24px;
  height: 24px;
  border-radius: 999px;
  display: grid;
  place-items: center;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent);
  font-size: 11.5px;
  font-weight: 700;
}
.who-name { max-width: 8em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.search {
  flex: 1;
  min-width: 200px;
  max-width: 340px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px 0 13px;
  height: 36px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--line);
  color: var(--text-3);
  transition:
    border-color var(--t-fast) var(--ease),
    background-color var(--t-fast) var(--ease),
    box-shadow var(--t-fast) var(--ease);
}
.search:hover { border-color: var(--line-strong); }
.search:focus-within {
  border-color: var(--accent);
  background: var(--surface-0);
  box-shadow: 0 0 0 3px rgb(242 166 59 / 0.14);
  color: var(--text-2);
}
.search-ico { flex: none; transition: color var(--t-fast) var(--ease); }
.search:focus-within .search-ico { color: var(--accent); }
.search input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: none;
  outline: none;
  color: var(--text);
  font-size: 13.5px;
}
.search input::placeholder { color: var(--text-3); }
.search input::-webkit-search-cancel-button { -webkit-appearance: none; appearance: none; }
.search-kbd {
  flex: none;
  min-width: 20px;
  height: 20px;
  display: grid;
  place-items: center;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--text-3);
  border: 1px solid var(--line);
  border-radius: 5px;
  background: var(--surface-2);
  transition: opacity var(--t-fast) var(--ease);
}
.search:focus-within .search-kbd { opacity: 0; pointer-events: none; }
.clear-btn {
  flex: none;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--text-2);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.clear-btn:hover { background: var(--surface-3); color: var(--text); }

.tools { margin-left: auto; }

@media (max-width: 960px) {
  .header.play-route { position: static; }
}
@media (max-width: 860px) {
  .bar { gap: 8px 12px; padding-top: 10px; padding-bottom: 10px; }
  .search { order: 3; max-width: none; flex-basis: 100%; }
  .search-kbd { display: none; }
  .nav { order: 4; flex-basis: 100%; overflow-x: auto; flex-wrap: nowrap; scrollbar-width: none; margin: 0 -14px; padding: 0 14px; }
  .nav-link { flex: none; }
  .who-name { display: none; }
}
@media (max-width: 640px) {
  .header.play-route { display: none; }
}
</style>
