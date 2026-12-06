<script setup lang="ts">
import type { AdminVideoDetail, AdminVideoRow, MergeCandidateItem, MergeCandidateList, MergeSide, Paged } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../../api.ts';
import VideoDetailSheet from '../../components/admin/VideoDetailSheet.vue';
import PagerNav from '../../components/PagerNav.vue';
import { refreshAdminStatus } from '../../lib/adminStatus.ts';

const route = useRoute();
const router = useRouter();
const q = ref(typeof route.query.q === 'string' ? route.query.q : '');
const list = ref<Paged<AdminVideoRow> | null>(null);
const selected = ref<AdminVideoDetail | null>(null);
const error = ref('');
const toast = ref('');
const busy = ref(false);
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function flash(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ''), 3500);
}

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

function search() {
  void router.replace({ query: { q: q.value.trim() || undefined } });
}

watch(() => [route.query.q, route.query.page], loadList);
watch(
  () => route.query.q,
  (v) => (q.value = typeof v === 'string' ? v : ''),
);

onMounted(() => {
  window.addEventListener('keydown', onMergeKey);
  return Promise.all([loadList(), loadMerges()]);
});
onBeforeUnmount(() => {
  clearTimeout(toastTimer);
  window.removeEventListener('keydown', onMergeKey);
});

const ago = (iso: string) =>
  new Date(iso).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

// ---------- 待确认合并 ----------
const tab = computed(() => (route.query.tab === 'merge' ? 'merge' : 'all'));
const setTab = (t: 'all' | 'merge') => router.replace({ query: t === 'merge' ? { tab: 'merge' } : { q: route.query.q || undefined } });
const merges = ref<MergeCandidateList | null>(null);
const skipped = ref(new Set<number>());
const scanning = ref(false);
const queue = computed(() => merges.value?.items.filter((i) => !skipped.value.has(i.id)) ?? []);
const curMergeId = ref<number | null>(null);
const curMerge = computed(() => queue.value.find((i) => i.id === curMergeId.value) ?? queue.value[0] ?? null);

function skip(i: MergeCandidateItem) {
  const idx = queue.value.findIndex((x) => x.id === i.id);
  skipped.value.add(i.id);
  curMergeId.value = queue.value[idx]?.id ?? queue.value[0]?.id ?? null;
}

function onMergeKey(e: KeyboardEvent) {
  if (tab.value !== 'merge' || busy.value || selected.value || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target as HTMLElement | null;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  const i = curMerge.value;
  if (!i) return;
  const k = e.key.toLowerCase();
  if (k === 'j') skip(i);
  else if (k === 'n') void resolve(i, 'reject');
  else if (k === 's') void resolve(i, 'merge', 'video');
  else if (k === 'm') void resolve(i, 'merge');
  else return;
  e.preventDefault();
}

async function loadMerges() {
  try {
    merges.value = await api.admin.merges();
  } catch (e) {
    flash((e as Error).message);
  }
}

async function scan() {
  scanning.value = true;
  try {
    const r = await api.admin.scanMerges();
    flash(r.scanned ? `检查了 ${r.scanned} 部新影片，新增 ${r.found} 条待确认` : '没有新影片需要检查');
    await Promise.all([loadMerges(), refreshAdminStatus()]);
  } catch (e) {
    flash((e as Error).message);
  } finally {
    scanning.value = false;
  }
}

async function resolve(item: MergeCandidateItem, action: 'merge' | 'reject', keep: 'target' | 'video' = 'target') {
  busy.value = true;
  const idx = queue.value.findIndex((x) => x.id === item.id);
  try {
    await api.admin.resolveMerge(item.id, action, keep);
    if (action === 'merge') {
      const [kept, gone] = keep === 'target' ? [item.target, item.video] : [item.video, item.target];
      flash(`已把「${gone.title}」并入 #${kept.id}「${kept.title}」`);
    } else flash('已标记为不是同一部，后续不再提示');
    await Promise.all([loadMerges(), loadList(), refreshAdminStatus()]);
    curMergeId.value = queue.value[idx]?.id ?? queue.value[0]?.id ?? null;
  } catch (e) {
    flash((e as Error).message);
  } finally {
    busy.value = false;
  }
}

const FIELDS: { key: keyof MergeSide; label: string }[] = [
  { key: 'title', label: '片名' },
  { key: 'year', label: '年份' },
  { key: 'category', label: '分类' },
  { key: 'area', label: '地区' },
  { key: 'director', label: '导演' },
  { key: 'actors', label: '主演' },
  { key: 'latestEp', label: '集数' },
  { key: 'doubanId', label: '豆瓣 ID' },
  { key: 'sources', label: '片源' },
];
function cell(side: MergeSide, key: keyof MergeSide) {
  if (key === 'latestEp') return side.latestEp ? `${side.latestEp}${side.totalEps && side.totalEps > side.latestEp ? ` / ${side.totalEps}` : ''}` : '—';
  const v = side[key];
  if (Array.isArray(v)) return v.join('、') || '—';
  return v == null || v === '' ? '—' : String(v);
}
const differs = (i: MergeCandidateItem, key: keyof MergeSide) => key !== 'sources' && cell(i.video, key) !== cell(i.target, key);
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
          待确认合并<span v-if="merges?.pending" class="cnt hot-cnt">{{ merges.pending }}</span>
        </button>
      </div>

      <form v-if="tab === 'all'" class="search-form" role="search" @submit.prevent="search">
        <label class="sr-only" for="vq">搜索影片</label>
        <input id="vq" v-model="q" class="input sm" type="search" placeholder="片名、拼音首字母或影片 ID" />
        <button type="submit" class="btn small">搜索</button>
      </form>
      <button v-else type="button" class="btn small" :disabled="scanning" @click="scan">
        {{ scanning ? '扫描中…' : '立即扫描' }}
      </button>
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

    <!-- 模式二：待确认合并 -->
    <template v-else>
      <div v-if="!queue.length" class="cinema-card card-b faint">
        {{ merges ? '当前没有待确认的疑似重复影片。' : '加载中…' }}
      </div>
      <div v-else class="merge-grid">
        <section class="cinema-card mq-card" aria-labelledby="mq-h">
          <div class="card-h">
            <h2 id="mq-h">候选队列 <span class="cnt-pill">{{ queue.length }}</span></h2>
            <span v-if="skipped.size" class="end hint">已跳过 {{ skipped.size }}</span>
          </div>
          <ul class="mq-list">
            <li v-for="i in queue" :key="i.id">
              <button type="button" class="mq-row" :class="{ on: curMerge?.id === i.id }" @click="curMergeId = i.id">
                <span class="score mono" :class="{ high: i.score >= 0.85 }">{{ Math.round(i.score * 100) }}</span>
                <span class="mq-grow">
                  <span class="mq-t">{{ i.target.title }} <span class="faint">↔</span> {{ i.video.title }}</span>
                  <span class="mq-d">{{ i.reasons.join(' · ') || '片名相似' }}</span>
                </span>
              </button>
            </li>
          </ul>
        </section>

        <section v-if="curMerge" class="cinema-card" aria-labelledby="cmp-h">
          <div class="card-h">
            <h2 id="cmp-h">
              相似度 <span class="score mono" :class="{ high: curMerge.score >= 0.85 }">{{ Math.round(curMerge.score * 100) }}%</span>
            </h2>
            <div class="end">
              <span v-for="r in curMerge.reasons" :key="r" class="badge line">{{ r }}</span>
            </div>
          </div>
          <div class="table-wrap">
            <table class="table cmp">
              <thead>
                <tr>
                  <th scope="col"><span class="sr-only">字段</span></th>
                  <th scope="col">已有 <RouterLink :to="`/v/${curMerge.target.id}`" class="mono link">#{{ curMerge.target.id }}</RouterLink></th>
                  <th scope="col">新采集 <RouterLink :to="`/v/${curMerge.video.id}`" class="mono link">#{{ curMerge.video.id }}</RouterLink></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="f in FIELDS" :key="f.key" :class="{ diff: differs(curMerge, f.key) }">
                  <th scope="row">{{ f.label }}</th>
                  <td>{{ cell(curMerge.target, f.key) }}</td>
                  <td>{{ cell(curMerge.video, f.key) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div class="cmp-foot">
            <span class="faint diff-note"><i class="sw" aria-hidden="true"></i>琥珀高亮为两边不同字段</span>
            <div class="c-acts">
              <button type="button" class="btn small ghost" @click="skip(curMerge)">跳过 <kbd>J</kbd></button>
              <button type="button" class="btn small ghost" :disabled="busy" @click="resolve(curMerge, 'reject')">不是同一部 <kbd>N</kbd></button>
              <button type="button" class="btn small" :disabled="busy" @click="resolve(curMerge, 'merge', 'video')">合并并保留新信息 <kbd>S</kbd></button>
              <button type="button" class="btn small primary" :disabled="busy" @click="resolve(curMerge, 'merge')">合并到 #{{ curMerge.target.id }} <kbd>M</kbd></button>
            </div>
          </div>
        </section>
      </div>
    </template>

    <VideoDetailSheet :video="selected" @close="selected = null" @updated="onVideoUpdated" @flash="flash" />
  </div>
</template>

<style scoped>
.search-form { display: flex; gap: 8px; flex: 0 1 320px; }
.search-form .input { flex: 1; min-width: 180px; }
.hot-cnt { color: var(--accent); opacity: 1; font-weight: 700; }
.nowrap { white-space: nowrap; }

.vt th:first-child, .vt td:first-child { padding-left: 20px; }
.vt th:last-child, .vt td:last-child { padding-right: 20px; }
.v-row { cursor: pointer; }
.v-row:hover td { background: rgb(244 239 230 / 0.03); }
.c-id { width: 72px; }
.c-src { width: 64px; text-align: center; }
.c-time { width: 120px; white-space: nowrap; }
.c-act { width: 76px; text-align: right; }
.vlink { background: none; border: 0; padding: 0; color: var(--text); font: inherit; font-weight: 500; cursor: pointer; text-align: left; }
.vlink:hover { color: var(--accent); }
.vmeta { margin-left: 8px; font-size: 12px; white-space: nowrap; }
.pager { margin: 0; padding: 14px 20px; border-top: 1px solid var(--line-soft); }

.merge-grid {
  display: grid;
  grid-template-columns: 320px minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}
@media (max-width: 960px) {
  .merge-grid { grid-template-columns: 1fr; }
}
.mq-list { list-style: none; margin: 0; padding: 8px; display: grid; gap: 2px; max-height: 520px; overflow-y: auto; }
.mq-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 10px;
  border: 0;
  border-radius: var(--r-sm);
  background: none;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.mq-row:hover { background: var(--surface-2); }
.mq-row.on { background: var(--surface-2); box-shadow: inset 3px 0 0 var(--accent); }
.mq-grow { flex: 1; min-width: 0; display: grid; gap: 2px; }
.mq-t { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13.5px; }
.mq-d { font-size: 12px; color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.score { flex: none; min-width: 38px; padding: 1px 7px; border-radius: 6px; background: var(--tint-warn); text-align: center; font-weight: 700; font-size: 12.5px; color: var(--warn); }
.score.high { background: var(--tint-ok); color: var(--ok-text); }

.cmp th[scope='row'] { width: 84px; font-weight: 400; color: var(--text-3); padding-left: 20px; }
.cmp td { width: 44%; }
.cmp tr.diff td { color: var(--warn); background: rgb(242 207 91 / 0.045); }
.cmp-foot { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; padding: 14px 20px; border-top: 1px solid var(--line-soft); }
.diff-note { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; }
.sw { width: 10px; height: 10px; border-radius: 2px; background: var(--warn); }

@media (max-width: 640px) {
  .search-form { flex: 1 1 100%; }
  .cmp-foot kbd { display: none; }
  .c-time, .c-id { display: none; }
}
</style>
