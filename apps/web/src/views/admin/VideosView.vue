<script setup lang="ts">
import type { AdminVideoDetail, AdminVideoRow, Paged } from '@vodhub/shared';
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../../api.ts';
import type MergeQueuePanel from '../../components/admin/MergeQueuePanel.vue';
import VideoDetailSheet from '../../components/admin/VideoDetailSheet.vue';
import PagerNav from '../../components/PagerNav.vue';
import { useToast } from '../../composables/useToast.ts';
import { refreshAdminStatus } from '../../lib/adminStatus.ts';

const route = useRoute();
const router = useRouter();
const q = ref(typeof route.query.q === 'string' ? route.query.q : '');
const list = ref<Paged<AdminVideoRow> | null>(null);
const selected = ref<AdminVideoDetail | null>(null);
const error = ref('');
const { message: toast, show: flash } = useToast(4200);
const pendingMerges = ref(0);
const mergePanel = ref<InstanceType<typeof MergeQueuePanel> | null>(null);

const tab = computed(() => (route.query.tab === 'merge' ? 'merge' : 'all'));
const setTab = (t: 'all' | 'merge') =>
  router.replace({ query: t === 'merge' ? { tab: 'merge' } : { q: route.query.q || undefined } });

const page = () => Number(route.query.page ?? 1) || 1;

async function loadList() {
  try {
    list.value = await api.admin.videos(typeof route.query.q === 'string' ? route.query.q : '', page());
    error.value = '';
  } catch (e) {
    error.value = (e as Error).message;
  }
}

async function openVideo(id: number) {
  try {
    selected.value = await api.admin.video(id);
  } catch (e) {
    flash((e as Error).message);
  }
}

async function onVideoUpdated(id: number) {
  await Promise.all([openVideo(id), loadList(), refreshAdminStatus()]);
}

async function onMerged() {
  await Promise.all([loadList(), refreshAdminStatus()]);
}

function search() {
  void router.replace({ query: { q: q.value.trim() || undefined } });
}

watch(() => [route.query.q, route.query.page], loadList);
watch(
  () => route.query.q,
  (v) => (q.value = typeof v === 'string' ? v : ''),
);

onMounted(() => {
  void loadList();
});

const ago = (iso: string) =>
  new Date(iso).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
</script>

<template>
  <div class="a-stack">
    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="toast" class="a-toast" role="status">{{ toast }}</p>

    <div class="ctrl-bar">
      <div class="chip-group" role="tablist" aria-label="影片管理视图">
        <button type="button" role="tab" class="chip" :class="{ on: tab === 'all' }" :aria-selected="tab === 'all'" @click="setTab('all')">
          全部影片<span v-if="list" class="cnt">{{ list.total.toLocaleString() }}</span>
        </button>
        <button type="button" role="tab" class="chip" :class="{ on: tab === 'merge' }" :aria-selected="tab === 'merge'" @click="setTab('merge')">
          待确认合并<span v-if="pendingMerges" class="cnt hot-cnt">{{ pendingMerges }}</span>
        </button>
      </div>

      <form v-if="tab === 'all'" class="search-form" role="search" @submit.prevent="search">
        <label class="sr-only" for="vq">搜索影片</label>
        <input id="vq" v-model="q" class="input sm" type="search" placeholder="片名、拼音首字母或影片 ID" />
        <button type="submit" class="btn small">搜索</button>
      </form>
      <div v-else class="merge-top-acts">
        <button
          type="button"
          role="switch"
          class="btn small ghost auto-toggle"
          :class="{ on: mergePanel?.autoMergeSafe ?? true }"
          :aria-checked="mergePanel?.autoMergeSafe ?? true"
          :disabled="mergePanel?.savingMergeOpt"
          title="定时扫描与增量采集后自动智能合并所有安全项（可批量项），仅保留需人工核对条目"
          @click="mergePanel?.toggleAutoMergeSafe()"
        >
          <span class="dot" :class="(mergePanel?.autoMergeSafe ?? true) ? 'ok' : 'off'" aria-hidden="true"></span>
          <span>后台自动合并安全项</span>
        </button>
        <button v-if="mergePanel?.skippedCount" type="button" class="btn small ghost" @click="mergePanel?.restoreSkipped()">
          恢复已跳过 ({{ mergePanel.skippedCount }})
        </button>
        <button type="button" class="btn small" :disabled="mergePanel?.scanning" @click="mergePanel?.scan()">
          {{ mergePanel?.scanning ? '扫描与合并中…' : (mergePanel?.autoMergeSafe ?? true) ? '立即扫描并自动合并' : '立即扫描' }}
        </button>
      </div>
    </div>

    <!-- 模式一：全部影片单栏影院表（点击行弹出详情抽屉） -->
    <section v-if="tab === 'all'" class="cinema-card" aria-label="影片列表">
      <div class="table-wrap">
        <table class="table vt">
          <thead>
            <tr>
              <th scope="col" class="c-id">ID</th>
              <th scope="col">片名</th>
              <th scope="col">分类</th>
              <th scope="col" class="c-src">片源</th>
              <th scope="col" class="c-time">更新时间</th>
              <th scope="col" class="c-act"><span class="sr-only">操作</span></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="v in list?.items ?? []" :key="v.id" class="v-row" @click="openVideo(v.id)">
              <td class="mono faint c-id">#{{ v.id }}</td>
              <td class="c-title">
                <button type="button" class="vlink" @click.stop="openVideo(v.id)">{{ v.title }}</button>
                <span class="vmeta faint">
                  <template v-if="v.year">{{ v.year }}</template>
                  <template v-if="v.year && v.latestEp"> · </template>
                  <template v-if="v.latestEp">第 {{ v.latestEp }} 集</template>
                </span>
              </td>
              <td class="faint nowrap">{{ v.category ?? '未分类' }}</td>
              <td class="c-src">
                <span class="badge mono" :class="v.sourceCount > 1 ? 'accent' : 'line'">{{ v.sourceCount }}</span>
              </td>
              <td class="mono faint c-time">{{ ago(v.updatedAt) }}</td>
              <td class="c-act">
                <button type="button" class="btn small ghost" @click.stop="openVideo(v.id)">管理</button>
              </td>
            </tr>
            <tr v-if="list && !list.items.length">
              <td colspan="6" class="faint" style="text-align: center; padding: 32px 12px">没有找到匹配的影片</td>
            </tr>
          </tbody>
        </table>
      </div>
      <PagerNav
        v-if="list && list.total > list.pageSize"
        class="pager"
        :page="list.page"
        :total="list.total"
        :page-size="list.pageSize"
        @go="(p) => router.replace({ query: { ...route.query, page: p } })"
      />
    </section>

    <!-- 模式二：待确认合并工作台（常驻挂载以保持待处理角标实时更新） -->
    <MergeQueuePanel
      ref="mergePanel"
      :active="tab === 'merge'"
      :blocked="!!selected"
      @flash="flash"
      @pending-change="pendingMerges = $event"
      @merged="onMerged"
    />

    <VideoDetailSheet :video="selected" @close="selected = null" @updated="onVideoUpdated" @flash="flash" />
  </div>
</template>

<style scoped>
.search-form { display: flex; gap: 8px; flex: 0 1 320px; }
.search-form .input { flex: 1; min-width: 180px; }
.merge-top-acts { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.btn.auto-toggle {
  gap: 6px;
  color: var(--text-2);
}
.btn.auto-toggle.on {
  color: var(--text);
  border-color: var(--line);
}
.hot-cnt { color: var(--accent-text); opacity: 1; font-weight: 700; }
.nowrap { white-space: nowrap; }

.vt th:first-child, .vt td:first-child { padding-left: 20px; }
.vt th:last-child, .vt td:last-child { padding-right: 20px; }
.v-row { cursor: pointer; }
.v-row:hover td { background: rgb(var(--ink-rgb) / 0.03); }
.c-id { width: 72px; }
.c-src { width: 64px; text-align: center; }
.c-time { width: 120px; white-space: nowrap; }
.c-act { width: 76px; text-align: right; }
.vlink { background: none; border: 0; padding: 0; color: var(--text); font: inherit; font-weight: 500; cursor: pointer; text-align: left; }
.vlink:hover { color: var(--accent-text); }
.vmeta { margin-left: 8px; font-size: 12px; white-space: nowrap; }
.pager { margin: 0; padding: 14px 20px; border-top: 1px solid var(--line-soft); }

@media (max-width: 640px) {
  .search-form { flex: 1 1 100%; }
  .c-time, .c-id { display: none; }
}
</style>
