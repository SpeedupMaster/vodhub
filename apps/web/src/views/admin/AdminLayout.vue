<script setup lang="ts">
/**
 * 后台统一单栏影院流外框：复用全站 AppHeader，仅提供追剧同款衬线页头与 AdminTabs 胶囊导航。
 */
import { computed, onBeforeUnmount, onMounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import '../../admin.css';
import AdminTabs from '../../components/admin/AdminTabs.vue';
import { adminStatus, collectTask, refreshAdminStatus, until, visibleTodoCount } from '../../lib/adminStatus.ts';

const route = useRoute();

const pageTitle = computed(() => (route.meta.title as string | undefined) ?? '站点管理');

const headerSummary = computed(() => {
  const d = adminStatus.value;
  if (!d) return '站点运行状态加载中…';
  const parts: string[] = [];
  const t = collectTask.value;
  if (!d.schedulerOn) parts.push('定时任务未启动（可手动触发）');
  else if (t?.running) parts.push('正在增量采集');
  else if (t?.nextRunAt) parts.push(`定时任务运行中 · 下次增量采集 ${until(t.nextRunAt)}`);
  else parts.push('定时任务运行中');
  if (visibleTodoCount.value > 0) parts.push(`${visibleTodoCount.value} 项待处理`);
  else parts.push('各项运行正常');
  return parts.join(' · ');
});

let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  void refreshAdminStatus();
  timer = setInterval(() => void refreshAdminStatus(), 60_000);
});
onBeforeUnmount(() => {
  clearInterval(timer);
});
watch(
  () => route.name,
  () => {
    void refreshAdminStatus();
  },
);
</script>

<template>
  <div class="container page admin-shell">
    <header class="head">
      <div class="title">
        <h1 class="title-serif">{{ pageTitle }}</h1>
        <p class="summary" :class="{ hot: visibleTodoCount > 0 }">{{ headerSummary }}</p>
      </div>
      <AdminTabs />
    </header>

    <RouterView v-slot="{ Component }">
      <Transition name="page-fade" mode="out-in">
        <component :is="Component" />
      </Transition>
    </RouterView>
  </div>
</template>

<style scoped>
.head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px 24px;
  flex-wrap: wrap;
  margin-bottom: 22px;
}
.title {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.title h1 {
  margin: 0;
  font-size: 30px;
  line-height: 1.2;
}
.summary {
  margin: 0;
  font-size: 13.5px;
  color: var(--text-2);
}
.summary.hot {
  color: var(--text);
}
@media (max-width: 640px) {
  .head { margin-bottom: 16px; gap: 12px; }
  .title h1 { font-size: 24px; }
}
</style>
