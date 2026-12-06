<script setup lang="ts">
import type { Category, CollectRun, SourceHealth, SourceSummary } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../../api.ts';
import SourceCategoryModal from '../../components/admin/SourceCategoryModal.vue';
import SourceDetailSheet from '../../components/admin/SourceDetailSheet.vue';
import SourceFormModal from '../../components/admin/SourceFormModal.vue';
import { useToast } from '../../composables/useToast.ts';
import { sourceHasIssue } from '../../lib/adminHelpers.ts';
import { adminStatus, ago, refreshAdminStatus } from '../../lib/adminStatus.ts';

const route = useRoute();
const router = useRouter();
const sources = ref<SourceSummary[]>([]);
const runs = ref<CollectRun[]>([]);
const siteCategories = ref<Category[]>([]);
const error = ref('');
const { message: toast, show: flash } = useToast(4000);
const loaded = ref(false);
const checkingAll = ref(false);
const collectingId = ref<number | null>(null);
let pollTimer: ReturnType<typeof setInterval> | undefined;

async function refresh() {
  try {
    const [s, r] = await Promise.all([api.admin.sources(), api.admin.runs()]);
    sources.value = s;
    runs.value = r;
    error.value = '';
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loaded.value = true;
  }
}

async function refreshAll() {
  await Promise.all([refresh(), refreshAdminStatus()]);
}

const anyRunning = computed(() => sources.value.some((s) => s.running));

onMounted(async () => {
  siteCategories.value = await api.categories().catch(() => []);
  await refresh();
  const fromQuery = Number(route.query.id);
  if (fromQuery && sources.value.some((s) => s.id === fromQuery)) {
    if (route.query.cat) openCategories(fromQuery);
    else openDetail(fromQuery);
  }
  pollTimer = setInterval(() => {
    if (anyRunning.value) void refresh();
  }, 2000);
});

onBeforeUnmount(() => {
  clearInterval(pollTimer);
});

type ListFilter = 'all' | 'issue' | 'off';
const listFilter = ref<ListFilter>('all');
const listQuery = ref('');

const noCategories = (s: SourceSummary) => s.categoriesTotal > 0 && s.categoriesMapped === 0;
const listFilters = computed(() => [
  { key: 'all' as const, label: '全部', count: sources.value.length },
  { key: 'issue' as const, label: '有问题', count: sources.value.filter(sourceHasIssue).length },
  { key: 'off' as const, label: '已停用', count: sources.value.filter((s) => !s.enabled).length },
]);

const shownSources = computed(() => {
  const q = listQuery.value.trim().toLowerCase();
  const filtered = sources.value.filter((s) => {
    if (listFilter.value === 'issue' && !sourceHasIssue(s)) return false;
    if (listFilter.value === 'off' && s.enabled) return false;
    return !q || s.name.toLowerCase().includes(q) || s.apiUrl.toLowerCase().includes(q);
  });
  return [...filtered].sort(
    (a, b) =>
      Number(sourceHasIssue(b)) - Number(sourceHasIssue(a)) ||
      Number(b.enabled) - Number(a.enabled) ||
      b.weight - a.weight,
  );
});

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

const uptimeBySource = computed(() => new Map((adminStatus.value?.uptime ?? []).map((u) => [u.sourceId, u])));
const CELL_TEXT = { ok: '全部正常', warn: '部分失败', bad: '大部分失败', none: '无检测' } as const;

const detailId = ref<number | null>(null);
const detailSource = computed(() => sources.value.find((s) => s.id === detailId.value) ?? null);
const detailUptime = computed(() =>
  detailId.value != null ? (uptimeBySource.value.get(detailId.value) ?? null) : null,
);

function openDetail(id: number) {
  detailId.value = id;
  void router.replace({ query: { ...route.query, id: String(id), cat: undefined } });
}
function closeDetail() {
  detailId.value = null;
  if (route.query.id) void router.replace({ query: { ...route.query, id: undefined, cat: undefined } });
}

const formOpen = ref(false);
const editingSource = ref<SourceSummary | null>(null);
function openForm(s?: SourceSummary) {
  if (detailId.value != null) closeDetail();
  editingSource.value = s ?? null;
  formOpen.value = true;
}
async function onFormSaved(createdId: number | null) {
  formOpen.value = false;
  await refreshAll();
  if (createdId != null) openCategories(createdId);
}

const catSource = ref<number | null>(null);
const catName = computed(() => sources.value.find((s) => s.id === catSource.value)?.name ?? '');
function openCategories(id: number) {
  if (detailId.value != null) closeDetail();
  catSource.value = id;
}

async function quickCollect(s: SourceSummary) {
  collectingId.value = s.id;
  try {
    await api.admin.collect(s.id, 'incremental', 24);
    flash(`${s.name}：已开始增量采集`);
    await refresh();
  } catch (e) {
    flash((e as Error).message);
  } finally {
    collectingId.value = null;
  }
}

async function checkAll() {
  checkingAll.value = true;
  try {
    const t = await api.admin.runTask('health-api', true);
    flash(t.lastError ?? t.lastResult ?? '全部源健康检测完成');
    await refreshAll();
  } catch (e) {
    flash((e as Error).message);
  } finally {
    checkingAll.value = false;
  }
}

async function onDeleted(id: number) {
  if (detailId.value === id) closeDetail();
  await refreshAll();
}

const STATUS_TEXT: Record<SourceHealth['status'], string> = {
  healthy: '健康',
  degraded: '降级',
  down: '不可用',
  unknown: '未检测',
};
const STATUS_CLASS: Record<SourceHealth['status'], string> = {
  healthy: 'ok',
  degraded: 'warn',
  down: 'bad',
  unknown: '',
};
const statusText = (h: SourceHealth) =>
  h.breaker === 'open' ? '熔断中' : h.breaker === 'half_open' ? '半开' : STATUS_TEXT[h.status];
const statusClass = (h: SourceHealth) => (h.breaker !== 'closed' ? 'bad' : STATUS_CLASS[h.status]);
const rowDot = (s: SourceSummary) => (s.running ? 'run' : !s.enabled ? 'off' : statusClass(s.health) || 'off');
</script>

<template>
  <div class="a-stack">
    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="toast" class="a-toast" role="status">{{ toast }}</p>

    <div class="ctrl-bar">
      <div class="chip-group" role="group" aria-label="按状态筛选采集源">
        <button
          v-for="f in listFilters"
          :key="f.key"
          type="button"
          class="chip"
          :class="{ on: listFilter === f.key }"
          :aria-pressed="listFilter === f.key"
          @click="listFilter = f.key"
        >
          {{ f.label }}<span class="cnt">{{ f.count }}</span>
        </button>
      </div>
      <div class="bar-right">
        <input v-model="listQuery" class="input sm search-in" type="search" placeholder="筛选名称或域名" aria-label="筛选采集源" />
        <button type="button" class="btn small" :disabled="checkingAll" @click="checkAll">
          {{ checkingAll ? '探测中…' : '全部探测' }}
        </button>
        <button type="button" class="btn small primary" @click="openForm()">+ 添加采集源</button>
      </div>
    </div>

    <div v-if="loaded && !sources.length && !error" class="cinema-card card-b empty-box">
      <p>还没有采集源。</p>
      <p class="faint">兼容苹果 CMS v10 接口（…/api.php/provide/vod），只采集 m3u8 线路，同名同年份自动合并。</p>
      <button type="button" class="btn primary" @click="openForm()">添加第一个采集源</button>
    </div>

    <div v-else-if="loaded && !shownSources.length" class="cinema-card card-b empty-box">
      <p class="faint">没有符合当前筛选条件的采集源。</p>
    </div>

    <div v-else class="src-list">
      <article
        v-for="s in shownSources"
        :key="s.id"
        class="src-card"
        :class="{ hot: sourceHasIssue(s), off: !s.enabled }"
      >
        <div class="src-id" @click="openDetail(s.id)">
          <span class="dot" :class="rowDot(s)" aria-hidden="true"></span>
          <div class="src-meta">
            <div class="src-top">
              <button
                type="button"
                class="src-name"
                :aria-label="`查看采集源 ${s.name} 详情`"
                @click.stop="openDetail(s.id)"
              >
                {{ s.name }}
              </button>
              <span v-if="s.health.breaker !== 'closed'" class="badge bad">{{ statusText(s.health) }}</span>
              <span v-else-if="s.running" class="badge accent">采集中</span>
              <span v-else-if="!s.enabled" class="badge line">已停用</span>
              <span v-else-if="s.health.stale" class="badge warn">停更</span>
              <span v-else class="badge" :class="statusClass(s.health)">{{ statusText(s.health) }}</span>
              <span v-if="s.enabled && noCategories(s)" class="badge warn">未绑定分类</span>
              <span class="badge line mono">权重 {{ s.weight }}</span>
            </div>
            <div class="src-host mono">
              {{ hostOf(s.apiUrl) }} · 上次采集 {{ ago(s.lastCollectedAt) }}
            </div>
          </div>
        </div>

        <div class="src-health">
          <div class="sh-top">
            <span class="faint">24h</span>
            <b class="mono" :class="statusClass(s.health)">
              {{ uptimeBySource.get(s.id)?.pct != null ? `${uptimeBySource.get(s.id)!.pct}%` : '—' }}
            </b>
            <span class="faint mono">
              · {{ s.health.apiLatencyMs != null ? `${s.health.apiLatencyMs}ms` : `分 ${s.health.score ?? '—'}` }}
            </span>
          </div>
          <div class="mini-ticks" role="img" :aria-label="`${s.name} 近 24 小时健康状态`">
            <i
              v-for="(c, idx) in (uptimeBySource.get(s.id)?.cells ?? Array(24).fill('none'))"
              :key="idx"
              :class="c"
              :title="`${24 - idx} 小时前：${CELL_TEXT[c as keyof typeof CELL_TEXT]}`"
            ></i>
          </div>
        </div>

        <div class="src-nums">
          <span>影片 <b class="mono">{{ s.videoCount.toLocaleString() }}</b></span>
          <span>分类 <b class="mono" :class="{ warn: noCategories(s) }">{{ s.categoriesMapped }}/{{ s.categoriesTotal }}</b></span>
        </div>

        <div class="src-acts">
          <button v-if="sourceHasIssue(s)" type="button" class="btn small primary" @click="openDetail(s.id)">详情与恢复</button>
          <button
            v-else
            type="button"
            class="btn small"
            :disabled="!s.enabled || s.running || collectingId === s.id"
            @click="quickCollect(s)"
          >
            {{ s.running || collectingId === s.id ? '采集中…' : '增量采集' }}
          </button>
          <button type="button" class="btn small ghost" @click="openCategories(s.id)">分类绑定</button>
          <button v-if="!sourceHasIssue(s)" type="button" class="btn small ghost" @click="openDetail(s.id)">详情</button>
        </div>
      </article>
    </div>

    <SourceDetailSheet
      :source="detailSource"
      :runs="runs"
      :uptime="detailUptime"
      @close="closeDetail"
      @edit="(s) => openForm(s)"
      @categories="(id) => openCategories(id)"
      @changed="refreshAll"
      @deleted="onDeleted"
      @flash="flash"
    />
    <SourceFormModal :open="formOpen" :source="editingSource" @close="formOpen = false" @saved="onFormSaved" @flash="flash" />
    <SourceCategoryModal :source-id="catSource" :source-name="catName" :site-categories="siteCategories" @close="catSource = null" @saved="refreshAll" @flash="flash" />
  </div>
</template>

<style scoped>
.bar-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.search-in { width: 196px; }
@media (max-width: 640px) {
  .bar-right { width: 100%; }
  .search-in { flex: 1 1 100%; width: 100%; }
}

.empty-box { display: grid; gap: 10px; justify-items: start; }
.empty-box p { margin: 0; font-size: 13.5px; }

.src-list { display: grid; gap: 12px; }
.src-card {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) auto auto auto;
  align-items: center;
  gap: 14px 20px;
  padding: 15px 20px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--rim);
  transition: border-color var(--t-fast) var(--ease);
}
.src-card:hover { border-color: var(--line-strong); }
.src-card.hot {
  border-color: rgb(240 110 110 / 0.36);
  background: linear-gradient(90deg, rgb(240 110 110 / 0.065), transparent 40%), var(--surface);
}
.src-card.off { opacity: 0.68; }

.src-id { display: flex; align-items: center; gap: 12px; min-width: 0; cursor: pointer; }
.src-meta { display: grid; gap: 3px; min-width: 0; }
.src-top { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.src-name {
  background: none;
  border: 0;
  padding: 0;
  color: var(--text);
  font: inherit;
  font-size: 15.5px;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}
.src-name:hover { color: var(--accent-text); }
.src-host { font-size: 12px; color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.src-health { display: grid; gap: 5px; justify-items: end; }
.sh-top { display: flex; align-items: center; gap: 6px; font-size: 12px; }
.sh-top b.ok { color: var(--ok-text); }
.sh-top b.warn { color: var(--warn); }
.sh-top b.bad { color: var(--bad-text); }

.src-nums { display: flex; gap: 16px; font-size: 12.5px; color: var(--text-2); white-space: nowrap; }
.src-nums b { color: var(--text); font-weight: 600; }
.src-nums b.warn { color: var(--warn); }

.src-acts { display: flex; align-items: center; gap: 6px; justify-content: flex-end; }

@media (max-width: 1080px) {
  .src-card { grid-template-columns: minmax(0, 1fr) auto; }
  .src-health { justify-items: start; }
  .src-acts { justify-content: flex-end; }
}
@media (max-width: 640px) {
  .src-card { grid-template-columns: 1fr; padding: 14px 16px; gap: 10px; }
  .src-acts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .src-acts .btn { min-height: 40px; }
}
</style>
