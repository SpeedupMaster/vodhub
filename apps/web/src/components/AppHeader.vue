<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api.ts';
import { avatarInitial, roleLabel } from '../lib/accountSettings.ts';
import { stopWatchUnread, watchUnread } from '../lib/inbox.ts';
import { canInstall, triggerInstall } from '../lib/pwa.ts';
import { isAdmin, me, user } from '../lib/session.ts';
import BrandMark from './BrandMark.vue';
import NotificationBell from './NotificationBell.vue';

const props = defineProps<{
  /** 播放页：平板取消吸顶，手机竖屏隐藏全局顶栏，改由播放器内返回键导航 */
  playRoute?: boolean;
  /** 首页：桌面端顶栏透明叠压在全宽主视觉上方（滚动渐入磨砂），移动端采用单行透明精简顶栏 */
  homeRoute?: boolean;
}>();

const route = useRoute();
const router = useRouter();
const q = ref('');
const searchInput = ref<HTMLInputElement | null>(null);
const mobileSearchInput = ref<HTMLInputElement | null>(null);
const scrolled = ref(false);
const mobileSearchOpen = ref(false);
const mobileMenuOpen = ref(false);
const mobileMenuWrap = ref<HTMLElement | null>(null);
const userMenuOpen = ref(false);
const userMenuWrap = ref<HTMLElement | null>(null);

watch(
  () => route.query.q,
  (v) => (q.value = typeof v === 'string' ? v : ''),
  { immediate: true },
);

watch(
  () => route.fullPath,
  () => {
    mobileSearchOpen.value = false;
    mobileMenuOpen.value = false;
    userMenuOpen.value = false;
  },
);

const nav = [
  { to: '/', label: '首页' },
  { to: '/browse/tv', label: '电视剧' },
  { to: '/browse/movie', label: '电影' },
  { to: '/browse/variety', label: '综艺' },
  { to: '/browse/anime', label: '动漫' },
  { to: '/browse/documentary', label: '纪录片' },
];
/** 隐藏的分类不出现在顶栏（直接打开链接仍然可以看） */
const visibleNav = computed(() => {
  const hidden = user.value?.hiddenCategories ?? [];
  return nav.filter((n) => !hidden.includes(n.to.replace('/browse/', '')));
});

const showUserMenu = computed(() => Boolean(me.value?.authRequired && user.value));
const userInitial = computed(() => (user.value ? avatarInitial(user.value.displayName, user.value.username) : '?'));
const userRoleBadge = computed(() => {
  const u = user.value;
  if (!u || (!u.owner && u.role !== 'admin')) return '';
  const label = roleLabel(u);
  return label === u.displayName ? '' : label;
});

const isMyRoute = computed(() => {
  const paths = showUserMenu.value
    ? ['/following', '/favorites', '/stats', '/settings', '/calendar']
    : ['/following', '/favorites', '/stats', '/settings', '/calendar', '/account'];
  return paths.some((p) => route.path === p || route.path.startsWith(`${p}/`));
});

function submit() {
  const v = q.value.trim();
  if (v) {
    mobileSearchOpen.value = false;
    void router.push({ name: 'search', query: { q: v } });
  }
}

function clearSearch() {
  q.value = '';
  if (mobileSearchOpen.value) mobileSearchInput.value?.focus();
  else searchInput.value?.focus();
}

async function toggleMobileSearch() {
  mobileMenuOpen.value = false;
  mobileSearchOpen.value = !mobileSearchOpen.value;
  if (mobileSearchOpen.value) {
    await nextTick();
    mobileSearchInput.value?.focus();
  }
}

function toggleMobileMenu() {
  mobileSearchOpen.value = false;
  mobileMenuOpen.value = !mobileMenuOpen.value;
}

function toggleUserMenu() {
  userMenuOpen.value = !userMenuOpen.value;
}

function onScroll() {
  scrolled.value = window.scrollY > 36;
}

function onDocPointerDown(e: MouseEvent) {
  const target = e.target as Node | null;
  if (!target) return;
  if (mobileMenuOpen.value && mobileMenuWrap.value && !mobileMenuWrap.value.contains(target)) {
    mobileMenuOpen.value = false;
  }
  if (userMenuOpen.value && userMenuWrap.value && !userMenuWrap.value.contains(target)) {
    userMenuOpen.value = false;
  }
}

function onGlobalKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    if (mobileMenuOpen.value) mobileMenuOpen.value = false;
    if (mobileSearchOpen.value) mobileSearchOpen.value = false;
    if (userMenuOpen.value) userMenuOpen.value = false;
    return;
  }
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target as HTMLElement | null;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  e.preventDefault();
  searchInput.value?.focus();
  searchInput.value?.select();
}

const canNotify = computed(() => Boolean(me.value && (!me.value.authRequired || user.value)));

watch(
  canNotify,
  (allowed) => {
    if (allowed) watchUnread();
    else stopWatchUnread();
  },
  { immediate: true },
);

watch(
  () => props.homeRoute,
  (isHome) => {
    if (isHome) {
      onScroll();
    } else {
      scrolled.value = false;
      mobileSearchOpen.value = false;
      mobileMenuOpen.value = false;
    }
  },
  { immediate: true },
);

onMounted(() => {
  window.addEventListener('keydown', onGlobalKey);
  window.addEventListener('scroll', onScroll, { passive: true });
  document.addEventListener('mousedown', onDocPointerDown);
  if (props.homeRoute) onScroll();
});

onBeforeUnmount(() => {
  stopWatchUnread();
  window.removeEventListener('keydown', onGlobalKey);
  window.removeEventListener('scroll', onScroll);
  document.removeEventListener('mousedown', onDocPointerDown);
});

async function logout() {
  mobileMenuOpen.value = false;
  userMenuOpen.value = false;
  await api.logout().catch(() => {});
  location.assign('/login');
}

function onInstallClick() {
  mobileMenuOpen.value = false;
  void triggerInstall();
}
</script>

<template>
  <header
    class="header"
    :class="{
      'play-route': playRoute,
      'home-route': homeRoute,
      'home-overlay': homeRoute && !scrolled && !mobileSearchOpen && !mobileMenuOpen,
    }"
  >
    <div class="container bar">
      <RouterLink to="/" class="logo" aria-label="VodHub 首页">
        <BrandMark class="logo-mark" :size="26" variant="solid" />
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
        <nav class="tools-nav" aria-label="快捷导航">
          <RouterLink
            to="/following"
            class="nav-link"
            :class="{ on: isMyRoute }"
            :aria-current="isMyRoute ? 'page' : undefined"
          >
            我的追剧
          </RouterLink>
          <RouterLink
            to="/history"
            class="nav-link"
            :class="{ on: route.path === '/history' }"
            :aria-current="route.path === '/history' ? 'page' : undefined"
          >
            观看记录
          </RouterLink>
          <RouterLink
            v-if="isAdmin"
            to="/admin"
            class="nav-link"
            :class="{ on: route.path.startsWith('/admin') }"
            :aria-current="route.path.startsWith('/admin') ? 'page' : undefined"
          >
            管理
          </RouterLink>
        </nav>

        <span v-if="canNotify || showUserMenu" class="tools-sep" aria-hidden="true" />

        <div v-if="canNotify || showUserMenu" class="tools-util">
          <NotificationBell v-if="canNotify" />

          <div v-if="showUserMenu && user" ref="userMenuWrap" class="user-menu-wrap">
            <button
              type="button"
              class="user-btn"
              :class="{ open: userMenuOpen, on: route.path === '/account' }"
              aria-haspopup="menu"
              :aria-expanded="userMenuOpen"
              :aria-label="`账号菜单：${user.displayName}`"
              :title="`账号：${user.username}`"
              @click="toggleUserMenu"
            >
              <span class="avatar" aria-hidden="true">{{ userInitial }}</span>
              <span class="who-name">{{ user.displayName }}</span>
              <svg
                class="user-caret"
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                stroke-width="1.75"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M4.5 6.25 8 9.75l3.5-3.5" />
              </svg>
            </button>

            <Transition name="mob-pop">
              <div v-if="userMenuOpen" class="user-pop" role="menu" aria-label="账号菜单">
                <div class="user-pop-head">
                  <span class="avatar lg" aria-hidden="true">{{ userInitial }}</span>
                  <div class="user-pop-meta">
                    <div class="user-pop-row">
                      <span class="user-pop-name">{{ user.displayName }}</span>
                      <span v-if="userRoleBadge" class="user-role-tag">{{ userRoleBadge }}</span>
                    </div>
                    <span class="user-pop-sub mono">{{ user.username }}</span>
                  </div>
                </div>
                <div class="user-pop-list">
                  <RouterLink
                    to="/account"
                    class="user-pop-item"
                    :class="{ on: route.path === '/account' }"
                    role="menuitem"
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <circle cx="12" cy="8" r="4" />
                      <path d="M5 20a7 7 0 0 1 14 0" />
                    </svg>
                    <span>账号设置</span>
                  </RouterLink>
                  <RouterLink
                    to="/settings"
                    class="user-pop-item"
                    :class="{ on: route.path === '/settings' }"
                    role="menuitem"
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4" />
                    </svg>
                    <span>推送与通知</span>
                  </RouterLink>
                  <div class="user-pop-sep" role="separator" />
                  <button type="button" class="user-pop-item danger" role="menuitem" @click="logout">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                      <path d="m16 17 5-5-5-5" />
                      <path d="M21 12H9" />
                    </svg>
                    <span>退出登录</span>
                  </button>
                </div>
              </div>
            </Transition>
          </div>
        </div>
      </div>
    </div>

    <!-- 首页移动端（≤ 760px）单行透明精简顶栏 + 原地展开搜索条 + 我的弹出菜单 -->
    <div v-if="homeRoute" class="mobile-home-shell">
      <div class="mobile-home-bar">
        <RouterLink to="/" class="logo" aria-label="VodHub 首页">
          <BrandMark class="logo-mark" :size="24" variant="solid" />
          <span class="logo-text sm title-serif">VodHub</span>
        </RouterLink>

        <div class="mobile-home-actions">
          <button
            type="button"
            class="mob-circle-btn"
            :class="{ on: mobileSearchOpen }"
            aria-label="搜索影片"
            :aria-expanded="mobileSearchOpen"
            @click="toggleMobileSearch"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
          </button>

          <NotificationBell v-if="canNotify" />

          <div ref="mobileMenuWrap" class="mob-menu-wrap">
            <button
              type="button"
              class="mob-circle-btn"
              :class="{ on: mobileMenuOpen }"
              aria-label="我的菜单"
              aria-haspopup="menu"
              :aria-expanded="mobileMenuOpen"
              @click.stop="toggleMobileMenu"
            >
              <span v-if="showUserMenu && user" class="mob-avatar">{{ userInitial }}</span>
              <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="8" r="4" />
                <path d="M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5" />
              </svg>
            </button>

            <Transition name="mob-pop">
              <nav v-if="mobileMenuOpen" class="mob-menu" role="menu" aria-label="快捷入口">
                <div v-if="showUserMenu && user" class="mob-menu-user">
                  <span class="avatar" aria-hidden="true">{{ userInitial }}</span>
                  <div class="mob-user-meta">
                    <span class="mob-user-name">{{ user.displayName }}</span>
                    <span class="mob-user-sub mono">{{ user.username }}</span>
                  </div>
                </div>
                <RouterLink to="/following" class="mob-menu-item" role="menuitem">我的追剧</RouterLink>
                <RouterLink to="/history" class="mob-menu-item" role="menuitem">观看记录</RouterLink>
                <RouterLink to="/favorites" class="mob-menu-item" role="menuitem">我的收藏</RouterLink>
                <RouterLink v-if="isAdmin" to="/admin" class="mob-menu-item" role="menuitem">站点管理</RouterLink>
                <button v-if="canInstall" type="button" class="mob-menu-item accent" role="menuitem" @click="onInstallClick">
                  安装到主屏幕
                </button>
                <template v-if="me?.authRequired && user">
                  <div class="mob-menu-sep" role="separator" />
                  <RouterLink to="/account" class="mob-menu-item" role="menuitem">账号设置</RouterLink>
                  <button type="button" class="mob-menu-item danger" role="menuitem" @click="logout">退出登录</button>
                </template>
              </nav>
            </Transition>
          </div>
        </div>
      </div>

      <Transition name="mob-pop">
        <form v-if="mobileSearchOpen" class="mob-search-drawer" role="search" @submit.prevent="submit">
          <label class="sr-only" for="mobile-home-search">搜索影片</label>
          <svg class="search-ico" aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            id="mobile-home-search"
            ref="mobileSearchInput"
            v-model="q"
            type="search"
            placeholder="片名、拼音首字母、演员"
            autocomplete="off"
          />
          <button v-if="q" type="button" class="clear-btn" aria-label="清空搜索" @click="clearSearch">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
          <button type="submit" class="mob-search-go">搜索</button>
        </form>
      </Transition>
    </div>
  </header>
</template>

<style scoped>
.header {
  position: sticky;
  top: 0;
  z-index: 30;
  padding-top: env(safe-area-inset-top, 0px);
  padding-left: env(safe-area-inset-left, 0px);
  padding-right: env(safe-area-inset-right, 0px);
  background: rgb(var(--bg-rgb) / 0.86);
  backdrop-filter: blur(16px) saturate(1.2);
  -webkit-backdrop-filter: blur(16px) saturate(1.2);
  border-bottom: 1px solid var(--line-soft);
  transition:
    background-color var(--t-mid) var(--ease),
    border-color var(--t-mid) var(--ease),
    backdrop-filter var(--t-mid) var(--ease);
}
.header.home-route {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
}
.header.home-overlay {
  background: linear-gradient(180deg, rgb(var(--bg-rgb) / 0.84) 0%, rgb(var(--bg-rgb) / 0.34) 68%, transparent 100%);
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  border-bottom-color: transparent;
}
.header.home-overlay .search {
  background: rgb(var(--bg-rgb) / 0.48);
  border-color: rgb(var(--ink-rgb) / 0.16);
  backdrop-filter: blur(10px);
}
.header.home-overlay .search:focus-within {
  background: var(--surface-0);
  border-color: var(--accent-text);
}
.header.home-overlay .user-btn {
  background: rgb(var(--bg-rgb) / 0.48);
  border-color: rgb(var(--ink-rgb) / 0.16);
  backdrop-filter: blur(10px);
}
.header.home-overlay .user-btn:hover,
.header.home-overlay .user-btn.open {
  background: rgb(var(--bg-rgb) / 0.72);
  border-color: rgb(var(--ink-rgb) / 0.24);
}

.bar {
  display: flex;
  align-items: center;
  gap: 10px 20px;
  min-height: 62px;
  padding-top: 12px;
  padding-bottom: 12px;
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
.logo:hover .logo-mark { transform: scale(1.05); }
.logo-text { font-size: 20px; color: var(--text); letter-spacing: -0.015em; }
.logo-text.sm { font-size: 18px; }

.nav { display: flex; align-items: center; gap: 2px; flex-wrap: wrap; }
.nav-link {
  position: relative;
  display: inline-flex;
  align-items: center;
  height: 36px;
  padding: 0 12px;
  color: var(--text-2);
  border-radius: var(--r-sm);
  font-size: 14px;
  white-space: nowrap;
  transition:
    color var(--t-fast) var(--ease),
    background-color var(--t-fast) var(--ease),
    box-shadow var(--t-fast) var(--ease),
    transform var(--t-fast) var(--ease);
}
.nav-link:hover { color: var(--text); background: rgb(var(--ink-rgb) / 0.055); }
.nav-link:active { transform: scale(0.97); }
.nav-link.on {
  color: var(--text);
  font-weight: 600;
  background: rgb(var(--ink-rgb) / 0.085);
  box-shadow: inset 0 0 0 1px rgb(var(--ink-rgb) / 0.09);
}
.nav-link.on:hover {
  background: rgb(var(--ink-rgb) / 0.105);
}

.avatar {
  width: 24px;
  height: 24px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent-text);
  font-size: 11.5px;
  font-weight: 700;
  flex: none;
}
.avatar.lg {
  width: 32px;
  height: 32px;
  font-size: 13px;
}
.who-name {
  max-width: 7.5em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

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
  border-color: var(--accent-text);
  background: var(--surface-0);
  box-shadow: 0 0 0 3px rgb(var(--accent-rgb) / 0.16);
  color: var(--text-2);
}
.search-ico { flex: none; transition: color var(--t-fast) var(--ease); }
.search:focus-within .search-ico { color: var(--accent-text); }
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

.tools {
  margin-left: auto;
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
}
.tools-nav {
  display: flex;
  align-items: center;
  gap: 2px;
}
.tools-sep {
  width: 1px;
  height: 16px;
  background: var(--line);
  margin: 0 10px;
  flex: none;
}
.tools-util {
  display: flex;
  align-items: center;
  gap: 6px;
}

.user-menu-wrap { position: relative; }
.user-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 36px;
  padding: 0 10px 0 6px;
  border-radius: 999px;
  border: 1px solid var(--line-soft);
  background: rgb(var(--ink-rgb) / 0.04);
  color: var(--text-2);
  font-size: 13.5px;
  cursor: pointer;
  transition:
    color var(--t-fast) var(--ease),
    background-color var(--t-fast) var(--ease),
    border-color var(--t-fast) var(--ease),
    transform var(--t-fast) var(--ease);
}
.user-btn:hover,
.user-btn.open {
  background: rgb(var(--ink-rgb) / 0.085);
  border-color: var(--line);
  color: var(--text);
}
.user-btn:active { transform: scale(0.97); }
.user-btn.on {
  border-color: var(--accent-border);
  background: rgb(var(--accent-rgb) / 0.1);
  color: var(--text);
}
.user-caret {
  color: var(--text-3);
  flex: none;
  margin-left: -2px;
  transition: transform var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.user-btn:hover .user-caret,
.user-btn.open .user-caret {
  color: var(--text-2);
}
.user-btn.open .user-caret {
  transform: rotate(180deg);
}

.user-pop {
  position: absolute;
  top: calc(100% + 10px);
  right: 0;
  width: 212px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shadow-lg), var(--rim);
  overflow: hidden;
  z-index: 60;
}
.user-pop-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  background: var(--surface-0);
  border-bottom: 1px solid var(--line-soft);
}
.user-pop-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
  line-height: 1.3;
}
.user-pop-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.user-pop-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.user-role-tag {
  flex: none;
  height: 18px;
  padding: 0 5px;
  border-radius: 5px;
  background: var(--accent-soft);
  color: var(--accent-text);
  font-size: 10.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
}
.user-pop-sub {
  font-size: 11.5px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.user-pop-list {
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.user-pop-item {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  min-height: 36px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-2);
  font-size: 13.5px;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.user-pop-item svg { flex: none; color: var(--text-3); transition: color var(--t-fast) var(--ease); }
.user-pop-item:hover { background: var(--surface-2); color: var(--text); }
.user-pop-item:hover svg { color: var(--text-2); }
.user-pop-item.on { background: rgb(var(--ink-rgb) / 0.075); color: var(--text); font-weight: 600; }
.user-pop-item.on svg { color: var(--accent-text); }
.user-pop-item.danger { color: var(--bad-text); }
.user-pop-item.danger svg { color: var(--bad-text); opacity: 0.85; }
.user-pop-item.danger:hover { background: var(--bad-soft); color: var(--bad-text); }
.user-pop-item.danger:hover svg { color: var(--bad-text); opacity: 1; }
.user-pop-sep { height: 1px; background: var(--line-soft); margin: 4px 6px; }

/* Mobile home compact header (only visible on homeRoute <= 760px) */
.mobile-home-shell { display: none; }
.mobile-home-bar {
  height: 52px;
  padding: 0 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.mobile-home-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.mobile-home-actions :deep(.bell-btn) {
  width: 40px;
  height: 40px;
  border-color: rgb(var(--ink-rgb) / 0.16);
  background: rgb(var(--bg-rgb) / 0.56);
  backdrop-filter: blur(10px);
  color: var(--text);
}
.mobile-home-actions :deep(.bell-btn:hover),
.mobile-home-actions :deep(.bell-btn.open) {
  border-color: var(--accent-border);
  background: var(--surface-2);
  color: var(--accent-text);
}
.mob-circle-btn {
  width: 40px;
  height: 40px;
  border-radius: 999px;
  border: 1px solid rgb(var(--ink-rgb) / 0.16);
  background: rgb(var(--bg-rgb) / 0.56);
  backdrop-filter: blur(10px);
  color: var(--text);
  display: grid;
  place-items: center;
  cursor: pointer;
  padding: 0;
  transition: border-color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.mob-circle-btn.on,
.mob-circle-btn:hover {
  border-color: var(--accent-border);
  background: var(--surface-2);
  color: var(--accent-text);
}
.mob-avatar {
  font-size: 13px;
  font-weight: 700;
  color: var(--accent-text);
}
.mob-menu-wrap { position: relative; }
.mob-menu {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  width: 196px;
  padding: 6px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shadow-lg), var(--rim);
  display: flex;
  flex-direction: column;
  gap: 2px;
  z-index: 40;
}
.mob-menu-user {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px 10px;
  border-bottom: 1px solid var(--line-soft);
  margin-bottom: 4px;
}
.mob-user-meta { min-width: 0; display: flex; flex-direction: column; line-height: 1.3; }
.mob-user-name { font-size: 13.5px; font-weight: 600; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mob-user-sub { font-size: 11px; color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mob-menu-item {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 40px;
  padding: 0 11px;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--text-2);
  font-size: 14px;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.mob-menu-item:hover { background: var(--surface-2); color: var(--text); }
.mob-menu-item.accent { color: var(--accent-text); }
.mob-menu-item.accent:hover { background: var(--accent-soft); color: var(--accent-text-hover); }
.mob-menu-item.danger { color: var(--bad-text); }
.mob-menu-item.danger:hover { background: var(--bad-soft); }
.mob-menu-sep { height: 1px; background: var(--line-soft); margin: 4px 6px; }

.mob-search-drawer {
  margin: 0 14px 10px;
  min-height: 46px;
  padding: 3px 4px 3px 13px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--accent-border);
  box-shadow: var(--shadow-md);
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-2);
}
.mob-search-drawer input {
  flex: 1;
  min-width: 0;
  min-height: 40px;
  border: 0;
  background: none;
  outline: none;
  color: var(--text);
  font-size: 14px;
}
.mob-search-drawer input::placeholder { color: var(--text-3); }
.mob-search-drawer input::-webkit-search-cancel-button { -webkit-appearance: none; appearance: none; }
.mob-search-drawer .clear-btn {
  width: 40px;
  height: 40px;
  background: transparent;
}
.mob-search-go {
  flex: none;
  min-height: 40px;
  padding: 0 15px;
  border-radius: 999px;
  border: 0;
  background: var(--accent);
  color: var(--accent-ink);
  font-size: 13.5px;
  font-weight: 700;
  cursor: pointer;
}

.mob-pop-enter-active { transition: opacity var(--t-fast) var(--ease), transform var(--t-fast) var(--ease); }
.mob-pop-leave-active { transition: opacity 110ms ease; }
.mob-pop-enter-from { opacity: 0; transform: translateY(-6px); }
.mob-pop-leave-to { opacity: 0; }

@media (max-width: 1240px) {
  .bar { gap: 10px 12px; }
  .nav-link { padding: 0 9px; }
  .search { min-width: 150px; }
  .tools-sep { margin: 0 6px; }
}
@media (max-width: 960px) {
  .header.play-route { position: static; }
}
@media (max-width: 860px) {
  .bar { gap: 8px 12px; padding-top: 10px; padding-bottom: 10px; }
  .search { order: 3; max-width: none; flex-basis: 100%; }
  .search-kbd { display: none; }
  .nav { order: 4; flex-basis: 100%; overflow-x: auto; flex-wrap: nowrap; scrollbar-width: none; margin: 0 -14px; padding: 0 14px; }
  .nav-link { flex: none; }
  .tools-sep { margin: 0 6px; }
  .who-name, .user-caret { display: none; }
  .user-btn {
    width: 36px;
    padding: 0;
    justify-content: center;
    background: transparent;
    border-color: transparent;
  }
  .user-btn .avatar { width: 26px; height: 26px; font-size: 12px; }
}
@media (max-width: 760px) {
  .header.home-route .bar { display: none; }
  .header.home-route .mobile-home-shell { display: block; }
}
@media (max-width: 640px) {
  .header.play-route { display: none; }
}
@media (max-width: 520px) {
  .tools { width: 100%; margin-left: 0; justify-content: space-between; }
  .tools-nav .nav-link { padding: 0 9px; font-size: 13.5px; }
  .tools-sep { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .header, .mob-pop-enter-active, .mob-pop-leave-active { transition: none; }
}
</style>
