import { createApp } from 'vue';
import App from './App.vue';
import { router } from './router.ts';
import './styles.css';

createApp(App).use(router).mount('#app');

// 标题用的宋体：自托管（国内连不上 Google Fonts），按 unicode-range 切片，页面用到哪些字才下哪些。
// 两百多条 @font-face 规则有 100 kB，异步加载，不挡首屏；到了之后标题从系统宋体换过来（font-display: swap）。
void import('@fontsource/noto-serif-sc/600.css');
void import('@fontsource/noto-serif-sc/700.css');

// 只在生产构建里注册 service worker，开发时避免缓存干扰热更新
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
