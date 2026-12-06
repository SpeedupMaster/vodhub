import { createRouter, createWebHistory } from 'vue-router';
import { isAdmin, loadMe } from './lib/session.ts';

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
    { path: '/favorites', name: 'favorites', component: () => import('./views/FavoritesView.vue') },
    { path: '/stats', name: 'stats', component: () => import('./views/StatsView.vue') },
    { path: '/stats/year/:year(\\d{4})?', name: 'stats-year', component: () => import('./views/YearView.vue') },
    { path: '/calendar', name: 'calendar', component: () => import('./views/CalendarView.vue') },
    { path: '/settings', name: 'settings', component: () => import('./views/SettingsView.vue') },
    { path: '/account', name: 'account', component: () => import('./views/AccountView.vue') },
    {
      path: '/admin',
      component: () => import('./views/admin/AdminLayout.vue'),
      meta: { admin: true },
      children: [
        {
          path: '',
          name: 'admin-dashboard',
          component: () => import('./views/admin/DashboardView.vue'),
          meta: { title: '站点概览' },
        },
        {
          path: 'sources',
          name: 'admin-sources',
          component: () => import('./views/admin/SourcesView.vue'),
          meta: { title: '采集源' },
        },
        {
          path: 'ad-rules',
          name: 'admin-ad-rules',
          component: () => import('./views/admin/AdRulesView.vue'),
          meta: { title: '去广告' },
        },
        {
          path: 'videos',
          name: 'admin-videos',
          component: () => import('./views/admin/VideosView.vue'),
          meta: { title: '影片' },
        },
        {
          path: 'users',
          name: 'admin-users',
          component: () => import('./views/admin/UsersView.vue'),
          meta: { title: '用户' },
        },
        {
          path: 'system',
          name: 'admin-system',
          component: () => import('./views/admin/SystemView.vue'),
          meta: { title: '系统' },
        },
      ],
    },
    {
      path: '/register',
      name: 'register',
      component: () => import('./views/RegisterView.vue'),
      meta: { public: true, bare: true },
    },
    {
      path: '/forgot',
      name: 'forgot',
      component: () => import('./views/ForgotView.vue'),
      meta: { public: true, bare: true },
    },
    {
      path: '/login',
      name: 'login',
      component: () => import('./views/LoginView.vue'),
      meta: { public: true, bare: true },
    },
    { path: '/:pathMatch(.*)*', name: 'not-found', component: () => import('./views/NotFoundView.vue') },
  ],
});

router.beforeEach(async (to) => {
  if (to.meta.public) return true;
  try {
    const me = await loadMe();
    if (me.authRequired && !me.authenticated) return { name: 'login', query: { next: to.fullPath } };
    if (to.meta.admin && !isAdmin.value) return { name: 'home' };
  } catch {
    // 网络错误时放行，由页面自己展示错误
  }
  return true;
});
