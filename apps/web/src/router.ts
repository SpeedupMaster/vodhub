import { createRouter, createWebHistory } from 'vue-router';
import { api } from './api.ts';

export const router = createRouter({
  history: createWebHistory(),
  scrollBehavior: (_to, _from, saved) => saved ?? { top: 0 },
  routes: [
    { path: '/', name: 'home', component: () => import('./views/HomeView.vue') },
    { path: '/browse/:category', name: 'browse', component: () => import('./views/BrowseView.vue') },
    { path: '/search', name: 'search', component: () => import('./views/SearchView.vue') },
    { path: '/v/:id(\\d+)', name: 'detail', component: () => import('./views/DetailView.vue') },
    { path: '/play/:id(\\d+)', name: 'play', component: () => import('./views/PlayView.vue') },
    { path: '/history', name: 'history', component: () => import('./views/HistoryView.vue') },
    { path: '/following', name: 'following', component: () => import('./views/FollowingView.vue') },
    { path: '/calendar', name: 'calendar', component: () => import('./views/CalendarView.vue') },
    { path: '/settings', name: 'settings', component: () => import('./views/SettingsView.vue') },
    { path: '/admin', name: 'admin-dashboard', component: () => import('./views/admin/DashboardView.vue') },
    { path: '/admin/sources', name: 'admin-sources', component: () => import('./views/admin/SourcesView.vue') },
    { path: '/admin/ad-rules', name: 'admin-ad-rules', component: () => import('./views/admin/AdRulesView.vue') },
    { path: '/admin/videos', name: 'admin-videos', component: () => import('./views/admin/VideosView.vue') },
    { path: '/admin/system', name: 'admin-system', component: () => import('./views/admin/SystemView.vue') },
    { path: '/login', name: 'login', component: () => import('./views/LoginView.vue'), meta: { public: true, bare: true } },
    { path: '/:pathMatch(.*)*', name: 'not-found', component: () => import('./views/NotFoundView.vue') },
  ],
});

let authChecked = false;
router.beforeEach(async (to) => {
  if (to.meta.public || authChecked) return true;
  try {
    const me = await api.me();
    if (me.authRequired && !me.authenticated) return { name: 'login', query: { next: to.fullPath } };
    authChecked = true;
  } catch {
    // 网络错误时放行，由页面自己展示错误
  }
  return true;
});
