<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import AppHeader from './components/AppHeader.vue';
import BrandMark from './components/BrandMark.vue';
import PwaInstallSheet from './components/PwaInstallSheet.vue';
import PwaStatusBar from './components/PwaStatusBar.vue';
import { canInstall, triggerInstall } from './lib/pwa.ts';

const route = useRoute();
// 首次导航完成前 route 还是初始位置（没有 meta）：先不渲染顶栏，免得登录页上也去请求未读数
const bare = computed(() => route.matched.length === 0 || Boolean(route.meta.bare));
const showFooter = computed(() => !bare.value && route.name !== 'play');
</script>

<template>
  <div class="app-shell">
    <AppHeader v-if="!bare" :play-route="route.name === 'play'" :home-route="route.name === 'home'" />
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
          <BrandMark :size="20" variant="subtle" />
          <span class="title-serif">VodHub</span>
          <span class="faint">私人影视放映室</span>
        </span>
        <nav class="foot-links" aria-label="页脚导航">
          <RouterLink to="/following">我的追剧</RouterLink>
          <RouterLink to="/favorites">收藏</RouterLink>
          <RouterLink to="/calendar">更新日历</RouterLink>
          <RouterLink to="/stats">观看统计</RouterLink>
          <RouterLink to="/history">观看记录</RouterLink>
          <button v-if="canInstall" type="button" class="foot-install" @click="triggerInstall">安装应用</button>
        </nav>
        <span class="foot-hint faint">按 <kbd>/</kbd> 快速搜索</span>
      </div>
    </footer>
    <PwaStatusBar />
    <PwaInstallSheet />
  </div>
</template>

<style scoped>
.app-shell {
  min-height: 100vh;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
}
.app-main { flex: 1; }
.site-footer {
  border-top: 1px solid var(--line-soft);
  background: var(--surface-0);
  padding: 20px 0 calc(20px + env(safe-area-inset-bottom, 0px));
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
.foot-links {
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
  color: var(--text-3);
}
.foot-links a:hover { color: var(--text); }
.foot-install {
  border: 0;
  background: none;
  padding: 0;
  color: var(--accent-text);
  cursor: pointer;
  transition: color var(--t-fast) var(--ease);
}
.foot-install:hover { color: var(--accent-text-hover); }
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
