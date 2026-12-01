<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import AppHeader from './components/AppHeader.vue';

const route = useRoute();
// 首次导航完成前 route 还是初始位置（没有 meta）：先不渲染顶栏，免得登录页上也去请求未读数
const bare = computed(() => route.matched.length === 0 || Boolean(route.meta.bare));
/** 后台有自己的外框（侧边栏、顶栏和 main），不再包一层 main */
const adminShell = computed(() => Boolean(route.meta.admin));
const showFooter = computed(() => !bare.value && route.name !== 'play');
</script>

<template>
  <RouterView v-if="adminShell" />
  <div v-else class="app-shell">
    <AppHeader v-if="!bare" :play-route="route.name === 'play'" />
    <main class="app-main">
      <RouterView v-slot="{ Component }">
        <Transition name="page-fade" mode="out-in">
          <component :is="Component" />
        </Transition>
      </RouterView>
    </main>
    <footer v-if="showFooter" class="site-footer">
      <div class="container foot-inner">
        <span class="foot-brand">
          <span class="foot-mark" aria-hidden="true">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z" /></svg>
          </span>
          <span class="title-serif">VodHub</span>
          <span class="faint">私人影视放映室</span>
        </span>
        <nav class="foot-links" aria-label="页脚导航">
          <RouterLink to="/following">我的追剧</RouterLink>
          <RouterLink to="/favorites">收藏</RouterLink>
          <RouterLink to="/calendar">更新日历</RouterLink>
          <RouterLink to="/stats">观看统计</RouterLink>
          <RouterLink to="/history">观看记录</RouterLink>
        </nav>
        <span class="foot-hint faint">按 <kbd>/</kbd> 快速搜索</span>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.app-shell {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}
.app-main { flex: 1; }
.site-footer {
  border-top: 1px solid var(--line-soft);
  background: var(--surface-0);
  padding: 20px 0;
  font-size: 13px;
}
.foot-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px 24px;
  flex-wrap: wrap;
}
.foot-brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text-2);
}
.foot-mark {
  width: 20px;
  height: 20px;
  border-radius: 5px;
  background: var(--accent-soft);
  color: var(--accent);
  display: grid;
  place-items: center;
}
.foot-links {
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
  color: var(--text-3);
}
.foot-links a:hover { color: var(--text); }
.foot-hint {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
}
.foot-hint kbd {
  font-family: var(--mono);
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 5px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-2);
}
@media (max-width: 640px) {
  .foot-hint { display: none; }
}
</style>
