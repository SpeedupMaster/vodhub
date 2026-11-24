<script setup lang="ts">
import type { Category, CollectRun, HealthCheckRow, SourceCategory, SourceHealth, SourceHealthDetail, SourceSummary, SourceTestResult } from '@vodhub/shared';
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, type SourceInput } from '../../api.ts';
import { adminStatus, refreshAdminStatus } from '../../lib/adminStatus.ts';

const route = useRoute();
const router = useRouter();
const sources = ref<SourceSummary[]>([]);
const runs = ref<CollectRun[]>([]);
const siteCategories = ref<Category[]>([]);
const error = ref('');
const toast = ref('');
const loaded = ref(false);
let pollTimer: ReturnType<typeof setInterval> | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function flash(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ''), 4000);
}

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
/** 改了源的状态（探测、恢复、停用）后侧边栏角标也要跟着变 */
async function refreshAll() {
  await Promise.all([refresh(), refreshAdminStatus()]);
}

const anyRunning = computed(() => sources.value.some((s) => s.running));

onMounted(async () => {
  siteCategories.value = await api.categories().catch(() => []);
  await refresh();
  // 从仪表盘跳过来时（?id=）直接选中对应的源；&cat=1 时打开分类绑定
  const fromQuery = Number(route.query.id);
  const initial = sources.value.find((s) => s.id === fromQuery) ?? sources.value.find(hasIssue) ?? sources.value[0];
  if (initial) await select(initial.id, false);
  if (fromQuery && route.query.cat && sources.value.some((s) => s.id === fromQuery)) await openCategories(fromQuery);
  // 有采集任务在跑时每 2 秒刷新一次进度
  pollTimer = setInterval(() => {
    if (anyRunning.value) void refresh();
  }, 2000);
});
onBeforeUnmount(() => {
  clearInterval(pollTimer);
  clearTimeout(toastTimer);
});

// ---------- 列表与选中 ----------
type ListFilter = 'all' | 'issue' | 'off';
const listFilter = ref<ListFilter>('all');
const listQuery = ref('');
const hasIssue = (s: SourceSummary) =>
  s.enabled && (s.health.breaker !== 'closed' || s.health.status === 'degraded' || s.health.status === 'down' || s.health.stale || noCategories(s));
/** 没绑定的分类就是“不采集”；只有一个都没绑时才算问题 */
const noCategories = (s: SourceSummary) => s.categoriesTotal > 0 && s.categoriesMapped === 0;
const listFilters = computed(() => [
  { key: 'all' as const, label: '全部', count: sources.value.length },
  { key: 'issue' as const, label: '有问题', count: sources.value.filter(hasIssue).length },
  { key: 'off' as const, label: '已停用', count: sources.value.filter((s) => !s.enabled).length },
]);
const shownSources = computed(() => {
  const q = listQuery.value.trim().toLowerCase();
  return sources.value.filter((s) => {
    if (listFilter.value === 'issue' && !hasIssue(s)) return false;
    if (listFilter.value === 'off' && s.enabled) return false;
    return !q || s.name.toLowerCase().includes(q) || s.apiUrl.toLowerCase().includes(q);
  });
});
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

const selectedId = ref<number | null>(null);
const selected = computed(() => sources.value.find((s) => s.id === selectedId.value) ?? null);
type DetailTab = 'overview' | 'health' | 'runs';
const tab = ref<DetailTab>('overview');
const detailEl = ref<HTMLElement | null>(null);

async function select(id: number, scroll = true) {
  if (selectedId.value !== id) {
    selectedId.value = id;
    tab.value = 'overview';
    void router.replace({ query: { ...route.query, id: String(id), cat: undefined } });
    void openHealth(id);
  }
  // 窄屏时详情在列表下面，选中后滚过去
  if (scroll && matchMedia('(max-width: 1100px)').matches) {
    await nextTick();
    detailEl.value?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

const selRuns = computed(() => runs.value.filter((r) => r.sourceId === selectedId.value));
const selUptime = computed(() => adminStatus.value?.uptime.find((u) => u.sourceId === selectedId.value) ?? null);
const CELL_TEXT = { ok: '全部正常', warn: '部分失败', bad: '大部分失败', none: '无检测' } as const;
const hourLabel = (i: number) => `${24 - i} 小时前`;

// ---------- 新增 / 编辑 ----------
const emptyForm = (): SourceInput & { id: number | null; headersText: string; backupText: string } => ({
  id: null,
  name: '',
  apiUrl: '',
  format: 'json',
  enabled: true,
  weight: 50,
  requestIntervalMs: 500,
  headers: {},
  adFilter: true,
  backupUrls: [],
  headersText: '',
  backupText: '',
});
const form = reactive(emptyForm());
const formOpen = ref(false);
const formError = ref('');
const saving = ref(false);

function openForm(s?: SourceSummary) {
  Object.assign(form, emptyForm());
  formError.value = '';
  if (s) {
    Object.assign(form, {
      ...s,
      headersText: Object.entries(s.headers)
        .map(([k, v]) => `${k}: ${v}`)
        .join('\n'),
      backupText: s.backupUrls.join('\n'),
    });
  }
  formOpen.value = true;
}

function parseHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

async function submitForm() {
  saving.value = true;
  formError.value = '';
  const body: SourceInput = {
    name: form.name,
    apiUrl: form.apiUrl,
    format: form.format,
    enabled: form.enabled,
    weight: Number(form.weight),
    requestIntervalMs: Number(form.requestIntervalMs),
    headers: parseHeaders(form.headersText),
    adFilter: form.adFilter,
    backupUrls: form.backupText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean),
  };
  try {
    if (form.id) {
      await api.admin.updateSource(form.id, body);
      flash('已保存');
    } else {
      const { id } = await api.admin.createSource(body);
      flash('已添加，正在自动绑定分类…');
      await api.admin.refreshCategories(id).catch(() => {});
      await refresh();
      await select(id, false);
      await openCategories(id);
    }
    formOpen.value = false;
    await refreshAll();
  } catch (e) {
    formError.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}

async function toggle(s: SourceSummary) {
  await api.admin.updateSource(s.id, { enabled: !s.enabled });
  await refreshAll();
}

async function remove(s: SourceSummary) {
  if (!confirm(`删除采集源「${s.name}」？只来自这个源的 ${s.videoCount} 条影片也会被删除，此操作不能撤销。`)) return;
  await api.admin.deleteSource(s.id);
  flash(`已删除 ${s.name}`);
  if (selectedId.value === s.id) selectedId.value = null;
  await refreshAll();
  const next = sources.value[0];
  if (next) await select(next.id, false);
}

// ---------- 测试 ----------
const testing = ref<number | null>(null);
const testResult = ref<{ id: number; result: SourceTestResult } | null>(null);
async function test(s: SourceSummary) {
  testing.value = s.id;
  try {
    testResult.value = { id: s.id, result: await api.admin.testSource(s.id) };
  } catch (e) {
    testResult.value = { id: s.id, result: { ok: false, latencyMs: 0, categories: 0, total: 0, pageCount: 0, sample: [], error: (e as Error).message } };
  } finally {
    testing.value = null;
  }
}

// ---------- 采集 ----------
async function collect(s: SourceSummary, mode: 'full' | 'incremental') {
  try {
    await api.admin.collect(s.id, mode, mode === 'incremental' ? 24 : undefined);
    flash(`${s.name}：已开始${mode === 'full' ? '全量' : '增量'}采集`);
    await refresh();
  } catch (e) {
    flash((e as Error).message);
  }
}

// ---------- 健康检测 ----------
const healthOpen = ref<number | null>(null);
const healthDetail = ref<SourceHealthDetail | null>(null);
const probing = ref<number | null>(null);
const checkingAll = ref(false);

async function openHealth(id: number) {
  healthOpen.value = id;
  healthDetail.value = null;
  try {
    const d = await api.admin.sourceHealth(id);
    if (healthOpen.value === id) healthDetail.value = d;
  } catch (e) {
    flash((e as Error).message);
  }
}

async function probe(s: SourceSummary) {
  probing.value = s.id;
  try {
    const r = await api.admin.probeSource(s.id);
    const play = r.play.length ? ` · 播放 ${r.play.filter((p) => p.ok).length}/${r.play.length}` : '';
    flash(`${s.name}：接口${r.api.ok ? '正常' : '失败'}${play}`);
    await Promise.all([refreshAll(), openHealth(s.id)]);
  } catch (e) {
    flash((e as Error).message);
  } finally {
    probing.value = null;
  }
}

async function resetBreaker(s: SourceSummary) {
  await api.admin.resetSource(s.id);
  flash(`${s.name}：已手动恢复`);
  await Promise.all([refreshAll(), openHealth(s.id)]);
}

async function checkAll() {
  checkingAll.value = true;
  try {
    const t = await api.admin.runTask('health-api', true);
    flash(t.lastError ?? t.lastResult ?? '检测完成');
    await refreshAll();
    if (healthOpen.value) await openHealth(healthOpen.value);
  } catch (e) {
    flash((e as Error).message);
  } finally {
    checkingAll.value = false;
  }
}

const STATUS_TEXT: Record<SourceHealth['status'], string> = { healthy: '健康', degraded: '降级', down: '不可用', unknown: '未检测' };
const STATUS_CLASS: Record<SourceHealth['status'], string> = { healthy: 'ok', degraded: 'warn', down: 'bad', unknown: '' };
const statusText = (h: SourceHealth) => (h.breaker === 'open' ? '熔断中' : h.breaker === 'half_open' ? '半开' : STATUS_TEXT[h.status]);
const statusClass = (h: SourceHealth) => (h.breaker !== 'closed' ? 'bad' : STATUS_CLASS[h.status]);
const rowDot = (s: SourceSummary) => (s.running ? 'run' : !s.enabled ? 'off' : statusClass(s.health) || 'off');
const cooldownOf = (openCount: number) => Math.min(10 * 2 ** Math.max(0, openCount - 1), 360);
const minutesUntil = (iso: string | null) => (iso ? Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 60000)) : 0);
const pct = (x: number) => `${Math.round(x * 100)}%`;
const partTone = (x: number) => (x >= 0.7 ? 'ok' : x >= 0.4 ? 'warn' : 'bad');
const LAYER_TAG: Record<HealthCheckRow['layer'], string> = { api: 'API ', play: 'PLAY', breaker: 'BRKR' };
const clock = (iso: string) => new Date(iso).toLocaleTimeString('zh-CN', { hour12: false });
const playDot = (p: SourceHealthDetail['layers']['play']) => (!p.total ? '' : p.ok === p.total ? 'ok' : p.ok ? 'warn' : 'bad');
const userDot = (u: SourceHealthDetail['layers']['user']) => (u.demotedLines ? 'bad' : u.fails24h ? 'warn' : 'ok');
const latencyTone = (ms: number | null) => (ms == null ? '' : ms >= 1500 ? 'warn' : '');
const PARTS = [
  { key: 'availability', label: '可用率 24h', weight: 0.4 },
  { key: 'speed', label: '速度', weight: 0.25 },
  { key: 'latency', label: '响应时间', weight: 0.15 },
  { key: 'freshness', label: '新鲜度', weight: 0.1 },
  { key: 'userFail', label: '用户失败率', weight: 0.1 },
] as const;

// ---------- 分类绑定 ----------
const catSource = ref<number | null>(null);
const catRows = ref<SourceCategory[]>([]);
const catSaving = ref(false);
const catName = computed(() => sources.value.find((s) => s.id === catSource.value)?.name ?? '');
/** 打开或重新拉取时的绑定，用来标出改动过的行 */
const catOrig = ref(new Map<number, number | null>());
const catQuery = ref('');
type CatFilter = 'all' | 'bound' | 'skip';
const catFilter = ref<CatFilter>('all');

function setCatRows(rows: SourceCategory[]) {
  catRows.value = rows;
  catOrig.value = new Map(rows.map((r) => [r.remoteTypeId, r.categoryId]));
}

async function openCategories(id: number) {
  catQuery.value = '';
  catFilter.value = 'all';
  setCatRows(await api.admin.categories(id));
  catSource.value = id;
}

const catDirty = (r: SourceCategory) => catOrig.value.get(r.remoteTypeId) !== r.categoryId;
const catChanged = computed(() => catRows.value.filter(catDirty).length);
const catBound = computed(() => catRows.value.filter((r) => r.categoryId != null).length);
const catFilters = computed(() => [
  { key: 'all' as const, label: '全部', count: catRows.value.length },
  { key: 'bound' as const, label: '已绑定', count: catBound.value },
  { key: 'skip' as const, label: '不采集', count: catRows.value.length - catBound.value },
]);

function catMatch(r: SourceCategory) {
  if (catFilter.value === 'bound' && r.categoryId == null) return false;
  if (catFilter.value === 'skip' && r.categoryId != null) return false;
  const q = catQuery.value.trim().toLowerCase().replace(/^#/, '');
  return !q || r.remoteName.toLowerCase().includes(q) || String(r.remoteTypeId) === q;
}

interface CatGroup {
  key: number;
  /** 顶级分类；源里父分类缺失的子类归到 parent 为 null 的“其他”组 */
  parent: SourceCategory | null;
  children: SourceCategory[];
}

/** 按顶级分类分组：源返回的列表是先列所有顶级再列子类，平铺显示时子类看起来像挂在最后一个顶级下面 */
const catGroups = computed<CatGroup[]>(() => {
  const byId = new Map(catRows.value.map((r) => [r.remoteTypeId, r]));
  const rootOf = (r: SourceCategory) => {
    let cur = r;
    for (let i = 0; i < 8 && cur.remoteParentId && byId.has(cur.remoteParentId); i++) cur = byId.get(cur.remoteParentId)!;
    return cur;
  };
  const groups = new Map<number, CatGroup>();
  const orphans: SourceCategory[] = [];
  for (const r of catRows.value) {
    if (!r.remoteParentId) groups.set(r.remoteTypeId, { key: r.remoteTypeId, parent: r, children: [] });
  }
  for (const r of catRows.value) {
    if (!r.remoteParentId) continue;
    const g = groups.get(rootOf(r).remoteTypeId);
    if (g) g.children.push(r);
    else orphans.push(r);
  }
  const list = [...groups.values()];
  if (orphans.length) list.push({ key: -1, parent: null, children: orphans });
  return list;
});

const visibleCatGroups = computed(() =>
  catGroups.value
    .map((g) => ({ ...g, visible: g.children.filter(catMatch) }))
    .filter((g) => g.visible.length || (g.parent && catMatch(g.parent))),
);

function bulkSetCategory(rows: SourceCategory[], e: Event) {
  const el = e.target as HTMLSelectElement;
  if (el.value === '') return;
  const id = el.value === 'skip' ? null : Number(el.value);
  for (const r of rows) r.categoryId = id;
  el.value = '';
}

/** Esc 关弹窗；但下拉列表展开时这一下只用来收起列表 */
function onCatEsc(e: KeyboardEvent) {
  const t = e.target as Element;
  const sel = t.closest?.('select');
  if (sel) {
    // 可定制下拉框展开时焦点落在列表里的 option 上
    if (t !== sel) return;
    try {
      if (sel.matches(':open')) return;
    } catch {
      return; // 不认识 :open 的浏览器判断不了列表开没开，焦点在下拉框上时就不关弹窗
    }
  }
  closeCategories();
}

function closeCategories() {
  if (catChanged.value && !confirm(`有 ${catChanged.value} 处改动还没保存，确定放弃吗？`)) return;
  catSource.value = null;
}

async function reloadRemoteCategories() {
  if (!catSource.value) return;
  if (catChanged.value && !confirm('重新拉取会丢掉还没保存的改动，继续吗？')) return;
  try {
    await api.admin.refreshCategories(catSource.value);
    setCatRows(await api.admin.categories(catSource.value));
  } catch (e) {
    flash((e as Error).message);
  }
}

function confirmPurge(rows: SourceCategory[]) {
  const list = rows.map((r) => `· ${r.remoteName}：${r.collected} 条`).join('\n');
  return confirm(
    `这些分类设为“不采集”，但之前采到的条目还在片库里：\n${list}\n\n` +
      '要一并移除吗？只来自这个源的影片会整部删除（观看记录、收藏也会删除）；其他源也有的影片只去掉这个源的线路。此操作不能撤销。\n\n' +
      '选“取消”只保存绑定，已有的条目保留。',
  );
}

async function saveCategories() {
  if (!catSource.value) return;
  catSaving.value = true;
  try {
    await api.admin.saveCategories(
      catSource.value,
      catRows.value.map((r) => ({ remoteTypeId: r.remoteTypeId, categoryId: r.categoryId })),
    );
    const id = catSource.value;
    // 设为“不采集”但之前已经采到条目的分类：问要不要一并移除，不然它们会一直留在片库里
    const leftover = catRows.value.filter((r) => r.categoryId == null && r.collected > 0);
    catSource.value = null;
    if (leftover.length && confirmPurge(leftover)) {
      const r = await api.admin.purgeCategories(id, leftover.map((x) => x.remoteTypeId));
      flash(
        `分类绑定已保存；移除了 ${r.entries} 条已采集的条目，删除 ${r.videosDeleted} 部影片` +
          (r.videosKept ? `，${r.videosKept} 部其他源也有，只去掉了这个源的线路` : ''),
      );
    } else flash('分类绑定已保存，下次采集生效');
    await refreshAll();
  } catch (e) {
    flash((e as Error).message);
  } finally {
    catSaving.value = false;
  }
}

// ---------- 格式化 ----------
const ago = (iso: string | null) => {
  if (!iso) return '从未';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  if (min < 1440) return `${Math.round(min / 60)} 小时前`;
  return `${Math.round(min / 1440)} 天前`;
};
const time = (iso: string) => new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const duration = (r: CollectRun) => {
  const end = r.finishedAt ? new Date(r.finishedAt).getTime() : Date.now();
  return `${Math.max(0, Math.round((end - new Date(r.startedAt).getTime()) / 1000))}s`;
};
</script>

<template>
  <div class="a-page">
    <div class="a-head">
      <div>
        <h1>采集源</h1>
        <p class="a-sub">兼容苹果 CMS v10 接口（…/api.php/provide/vod），只采集 m3u8 线路；同名同年份的影片自动合并。</p>
      </div>
      <div class="a-actions">
        <button type="button" class="btn" :disabled="checkingAll" @click="checkAll">{{ checkingAll ? '检测中…' : '全部健康检测' }}</button>
        <button type="button" class="btn primary" @click="openForm()">添加采集源</button>
      </div>
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="toast" class="a-toast" role="status">{{ toast }}</p>

    <div v-if="loaded && !sources.length && !error" class="panel panel-b empty-src">
      <p>还没有采集源。</p>
      <p class="faint">本地演示可以先运行 <code>pnpm mock:cms</code>，然后添加 http://127.0.0.1:8790/a/api.php/provide/vod</p>
    </div>

    <div v-else class="cols src-cols">
      <!-- 左：源列表 + 采集日志 -->
      <div class="col-main">
        <section class="panel" aria-labelledby="list-title">
          <div class="panel-h">
            <h2 id="list-title">全部源 <span class="count">{{ sources.length }}</span></h2>
            <div class="end">
              <input v-model="listQuery" class="input sm list-search" type="search" placeholder="按名称或地址筛选" aria-label="筛选采集源" />
              <div class="row chips" role="group" aria-label="按状态筛选">
                <button
                  v-for="f in listFilters"
                  :key="f.key"
                  type="button"
                  class="chip"
                  :class="{ on: listFilter === f.key }"
                  :aria-pressed="listFilter === f.key"
                  @click="listFilter = f.key"
                >
                  {{ f.label }} <span class="mono cnt">{{ f.count }}</span>
                </button>
              </div>
            </div>
          </div>
          <div class="table-wrap">
            <table class="table src-table">
              <thead>
                <tr>
                  <th>采集源</th>
                  <th>健康分</th>
                  <th class="num">接口</th>
                  <th class="num">影片</th>
                  <th class="num">权重</th>
                  <th>上次采集</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="s in shownSources"
                  :key="s.id"
                  :class="{ sel: s.id === selectedId, off: !s.enabled }"
                  @click="select(s.id)"
                >
                  <td>
                    <div class="src-cell">
                      <span class="dot" :class="rowDot(s)" aria-hidden="true"></span>
                      <div class="src-name">
                        <button type="button" class="name-btn" :aria-current="s.id === selectedId ? 'true' : undefined" @click.stop="select(s.id)">
                          {{ s.name }}
                        </button>
                        <span v-if="s.health.breaker !== 'closed'" class="badge bad">{{ statusText(s.health) }}</span>
                        <span v-else-if="s.running" class="badge accent">采集中</span>
                        <span v-else-if="!s.enabled" class="badge line">已停用</span>
                        <span v-else-if="s.health.stale" class="badge warn">停更</span>
                        <span v-if="s.enabled && noCategories(s)" class="badge warn" title="没有绑定任何分类，这个源什么都不会采集">未绑定分类</span>
                        <span v-if="!s.adFilter" class="badge line" title="这个源的播放地址不经去广告代理">不去广告</span>
                      </div>
                      <div class="host mono">{{ hostOf(s.apiUrl) }}</div>
                    </div>
                  </td>
                  <td>
                    <span class="score" :title="s.health.score == null ? '还没有检测数据' : `健康分 ${s.health.score} · ${statusText(s.health)}`">
                      <span class="bar" aria-hidden="true"><i :class="statusClass(s.health)" :style="{ width: `${s.health.score ?? 0}%` }"></i></span>
                      <span class="mono">{{ s.health.score ?? '—' }}</span>
                    </span>
                  </td>
                  <td class="num mono" :class="latencyTone(s.health.apiLatencyMs)">{{ s.health.apiLatencyMs != null ? `${s.health.apiLatencyMs}ms` : '—' }}</td>
                  <td class="num mono">{{ s.videoCount.toLocaleString() }}</td>
                  <td class="num mono">{{ s.weight }}</td>
                  <td class="faint nowrap">{{ ago(s.lastCollectedAt) }}</td>
                </tr>
                <tr v-if="!shownSources.length"><td colspan="6" class="faint">{{ loaded ? '没有符合条件的采集源' : '加载中…' }}</td></tr>
              </tbody>
            </table>
          </div>
          <p class="formula faint">
            健康分 = 0.4 可用率(24h) + 0.25 速度 + 0.15 响应时间 + 0.1 新鲜度 + 0.1 ×（1 − 用户失败率）；≥70 健康，40–70 降级，&lt;40 不可用
          </p>
        </section>

        <section class="panel runs-panel" aria-labelledby="runs-title">
          <div class="panel-h">
            <h2 id="runs-title">采集日志</h2>
            <span class="hint">所有源最近的采集</span>
            <div class="end"><button type="button" class="btn small ghost" @click="refresh">刷新</button></div>
          </div>
          <div class="table-wrap">
            <table class="table runs-table">
              <thead>
                <tr><th>开始时间</th><th>采集源</th><th>模式</th><th>状态</th><th class="num">页数</th><th class="num">新增</th><th class="num">更新</th><th class="num">未变</th><th class="num">跳过</th><th class="num">耗时</th></tr>
              </thead>
              <tbody>
                <tr v-for="r in runs" :key="r.id">
                  <td class="mono nowrap">{{ time(r.startedAt) }}</td>
                  <td class="nowrap">{{ r.sourceName }}</td>
                  <td class="nowrap">{{ r.mode === 'full' ? '全量' : '增量' }}</td>
                  <td>
                    <span v-if="r.status === 'running'" class="badge accent">进行中</span>
                    <span v-else-if="r.status === 'ok'" class="badge ok">完成</span>
                    <span v-else class="badge bad" :title="r.error ?? ''">失败</span>
                    <div v-if="r.error" class="err">{{ r.error }}</div>
                  </td>
                  <td class="num mono">{{ r.pages }}</td>
                  <td class="num mono">{{ r.added }}</td>
                  <td class="num mono">{{ r.updated }}</td>
                  <td class="num mono">{{ r.unchanged }}</td>
                  <td class="num mono">{{ r.skipped }}</td>
                  <td class="num mono">{{ duration(r) }}</td>
                </tr>
                <tr v-if="!runs.length"><td colspan="10" class="faint">暂无记录</td></tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <!-- 右：选中源的详情 -->
      <div ref="detailEl" class="col-side detail-col">
        <section v-if="selected" class="panel detail" :aria-label="`${selected.name} 详情`">
          <div class="d-head">
            <div class="d-title">
              <h2>{{ selected.name }}</h2>
              <span class="badge" :class="statusClass(selected.health)">{{ statusText(selected.health) }}</span>
              <span v-if="selected.running" class="badge accent">采集中</span>
              <span v-if="!selected.enabled" class="badge line">已停用</span>
            </div>
            <div class="d-url mono">{{ selected.apiUrl }}</div>
            <div class="d-actions">
              <button type="button" class="btn small primary" :disabled="probing === selected.id" @click="probe(selected)">
                {{ probing === selected.id ? '探测中…' : '立即探测' }}
              </button>
              <button type="button" class="btn small" :disabled="testing === selected.id" @click="test(selected)">{{ testing === selected.id ? '测试中…' : '测试连接' }}</button>
              <button type="button" class="btn small" @click="openCategories(selected.id)">
                分类绑定 <span class="mono" :class="{ warnc: noCategories(selected) }">{{ selected.categoriesMapped }}/{{ selected.categoriesTotal }}</span>
              </button>
              <button type="button" class="btn small" :disabled="selected.running" @click="collect(selected, 'incremental')">增量采集</button>
              <button type="button" class="btn small" :disabled="selected.running" @click="collect(selected, 'full')">全量采集</button>
              <button type="button" class="btn small ghost" @click="openForm(selected)">编辑</button>
              <button type="button" class="btn small ghost" @click="toggle(selected)">{{ selected.enabled ? '停用' : '启用' }}</button>
              <button type="button" class="btn small ghost danger" @click="remove(selected)">删除</button>
            </div>
          </div>

          <div class="utabs d-tabs" role="tablist" aria-label="详情">
            <button type="button" role="tab" class="utab" :class="{ on: tab === 'overview' }" :aria-selected="tab === 'overview'" @click="tab = 'overview'">概览</button>
            <button type="button" role="tab" class="utab" :class="{ on: tab === 'health' }" :aria-selected="tab === 'health'" @click="tab = 'health'">健康明细</button>
            <button type="button" role="tab" class="utab" :class="{ on: tab === 'runs' }" :aria-selected="tab === 'runs'" @click="tab = 'runs'">
              采集记录 <span class="count">{{ selRuns.length }}</span>
            </button>
          </div>

          <!-- 概览 -->
          <div v-if="tab === 'overview'" class="panel-b d-body" role="tabpanel">
            <div v-if="selected.health.breaker !== 'closed'" class="notice bad">
              <span class="dot bad" aria-hidden="true"></span>
              <div class="grow-n">
                <strong>{{ selected.health.breaker === 'open' ? '熔断中' : '半开，等待探测' }}</strong>
                <div class="muted">
                  连续 {{ selected.health.consecutiveFails }} 次失败 · 冷却 {{ cooldownOf(selected.health.openCount) }} 分钟（第 {{ selected.health.openCount }} 次熔断{{
                    selected.health.openCount > 1 ? '，冷却加倍' : ''
                  }}） ·
                  {{ selected.health.breaker === 'open' ? `${minutesUntil(selected.health.openUntil)} 分钟后进入半开探测` : '下一次检测即为探测' }}
                </div>
                <div class="faint">熔断期间暂停定时采集，播放时这个源排在最后。</div>
              </div>
              <button type="button" class="btn small ghost" @click="resetBreaker(selected)">手动恢复</button>
            </div>
            <div v-else-if="selected.health.consecutiveFails > 0" class="notice warn">
              <span class="dot warn" aria-hidden="true"></span>
              <div class="grow-n">连续失败 {{ selected.health.consecutiveFails }} 次，再失败几次会熔断。</div>
            </div>
            <div v-if="selected.health.stale" class="notice warn">
              <span class="dot warn" aria-hidden="true"></span>
              <div class="grow-n">超过 48 小时没有新数据（最新一条 {{ ago(selected.health.latestDataAt) }}），源站可能停更了。</div>
            </div>

            <div v-if="testResult?.id === selected.id" class="test" :class="testResult.result.ok ? 'ok' : 'bad'">
              <template v-if="testResult.result.ok">
                <div>
                  连接正常 · <span class="mono">{{ testResult.result.latencyMs }}ms</span> · {{ testResult.result.categories }} 个分类 · 共
                  <span class="mono">{{ testResult.result.total }}</span> 条
                </div>
                <ul class="sample">
                  <li v-for="x in testResult.result.sample" :key="x.title">
                    {{ x.title }} <span class="faint">线路 {{ x.lines }}，其中 m3u8 {{ x.hlsLines }}</span>
                  </li>
                </ul>
              </template>
              <template v-else>连接失败：{{ testResult.result.error }}</template>
            </div>

            <div class="score-big">
              <div>
                <div class="k">健康分</div>
                <div class="v mono" :class="statusClass(selected.health)">{{ selected.health.score ?? '—' }}</div>
              </div>
              <div v-if="selected.health.parts" class="parts">
                <div v-for="p in PARTS" :key="p.key" class="part">
                  <span class="pl">{{ p.label }} <span class="faint mono">×{{ p.weight }}</span></span>
                  <span class="bar" aria-hidden="true"><i :class="partTone(selected.health.parts[p.key])" :style="{ width: pct(selected.health.parts[p.key]) }"></i></span>
                  <span class="mono pv">{{ pct(selected.health.parts[p.key]) }}</span>
                </div>
              </div>
              <p v-else class="faint">还没有检测数据，点“立即探测”检测一次。</p>
            </div>

            <div v-if="selUptime" class="uptime">
              <div class="k">
                过去 24 小时
                <span class="mono">{{ selUptime.pct == null ? '—' : `${selUptime.pct}%` }}</span>
              </div>
              <div class="cells" role="img" :aria-label="`过去 24 小时可用率 ${selUptime.pct ?? '无数据'}%`">
                <i v-for="(c, i) in selUptime.cells" :key="i" :class="c" :title="`${hourLabel(i)} · ${CELL_TEXT[c]}`"></i>
              </div>
            </div>

            <dl class="facts">
              <div><dt>影片</dt><dd class="mono">{{ selected.videoCount.toLocaleString() }}</dd></div>
              <div><dt>权重</dt><dd class="mono">{{ selected.weight }}</dd></div>
              <div><dt>接口响应</dt><dd class="mono" :class="latencyTone(selected.health.apiLatencyMs)">{{ selected.health.apiLatencyMs != null ? `${selected.health.apiLatencyMs}ms` : '—' }}</dd></div>
              <div><dt>最新数据</dt><dd :class="{ warnc: selected.health.stale }">{{ ago(selected.health.latestDataAt) }}</dd></div>
              <div><dt>上次采集</dt><dd>{{ ago(selected.lastCollectedAt) }}</dd></div>
              <div><dt>上次检测</dt><dd>{{ ago(selected.health.lastCheckAt) }}</dd></div>
              <div><dt>请求间隔</dt><dd class="mono">{{ selected.requestIntervalMs }}ms</dd></div>
              <div><dt>格式 / 去广告</dt><dd>{{ selected.format.toUpperCase() }} · {{ selected.adFilter ? '开' : '关' }}</dd></div>
            </dl>

            <div>
              <h3 class="d-h3">备用地址</h3>
              <div class="log mono">
                <div v-for="u in selected.backupUrls" :key="u">{{ u }}</div>
                <div v-if="!selected.backupUrls.length" class="faint">未设置。主地址失败时会依次尝试备用地址，可在“编辑”里添加。</div>
              </div>
            </div>
          </div>

          <!-- 健康明细 -->
          <div v-else-if="tab === 'health'" class="panel-b d-body" role="tabpanel">
            <p v-if="!healthDetail || healthOpen !== selected.id" class="faint">加载中…</p>
            <template v-else>
              <ul class="lrows layers">
                <li class="lrow">
                  <span class="dot" :class="healthDetail.layers.api ? (healthDetail.layers.api.ok ? 'ok' : 'bad') : 'off'" aria-hidden="true"></span>
                  <div class="grow">
                    <span class="t">接口层 <span class="faint lf">每 5 分钟</span></span>
                    <span class="d mono">{{ healthDetail.layers.api?.detail ?? '尚未检测' }}</span>
                  </div>
                  <span v-if="healthDetail.layers.api" class="faint lt">{{ ago(healthDetail.layers.api.checkedAt) }}</span>
                </li>
                <li class="lrow">
                  <span class="dot" :class="playDot(healthDetail.layers.play) || 'off'" aria-hidden="true"></span>
                  <div class="grow">
                    <span class="t">播放层 <span class="faint lf">每 30 分钟，抽 3 集</span></span>
                    <span class="d mono">
                      <template v-if="healthDetail.layers.play.total">
                        {{ healthDetail.layers.play.ok }}/{{ healthDetail.layers.play.total }} 成功
                        <template v-if="healthDetail.layers.play.avgSpeedKBps != null"> · 平均 {{ healthDetail.layers.play.avgSpeedKBps }}KB/s</template>
                      </template>
                      <template v-else>尚未检测</template>
                    </span>
                    <span v-if="healthDetail.layers.play.total && healthDetail.layers.play.ok < healthDetail.layers.play.total" class="d mono bad wrap">
                      {{ healthDetail.layers.play.detail }}
                    </span>
                  </div>
                  <span v-if="healthDetail.layers.play.at" class="faint lt">{{ ago(healthDetail.layers.play.at) }}</span>
                </li>
                <li class="lrow">
                  <span class="dot" :class="userDot(healthDetail.layers.user)" aria-hidden="true"></span>
                  <div class="grow">
                    <span class="t">用户层 <span class="faint lf">播放器实时上报</span></span>
                    <span class="d mono">
                      24h 成功 {{ healthDetail.layers.user.oks24h }} · 失败 {{ healthDetail.layers.user.fails24h }} · 10 分钟内失败 {{ healthDetail.layers.user.fails10m }}
                    </span>
                    <span v-if="healthDetail.layers.user.demotedLines" class="d bad wrap">{{ healthDetail.layers.user.demotedLines }} 条线路近期多次失败，已排到后面</span>
                  </div>
                </li>
              </ul>
              <div>
                <h3 class="d-h3">最近检测记录</h3>
                <div class="log mono tall">
                  <div v-for="c in healthDetail.log" :key="c.id" :class="{ bad: !c.ok && c.layer !== 'breaker', brk: c.layer === 'breaker' }">
                    <span class="faint">{{ clock(c.checkedAt) }}</span>  {{ LAYER_TAG[c.layer] }}  {{ c.detail }}
                  </div>
                  <div v-if="!healthDetail.log.length" class="faint">暂无记录，点“立即探测”检测一次</div>
                </div>
              </div>
            </template>
          </div>

          <!-- 采集记录 -->
          <div v-else class="d-body" role="tabpanel">
            <ul class="lrows panel-b">
              <li v-for="r in selRuns" :key="r.id" class="lrow">
                <span class="dot" :class="r.status === 'running' ? 'run' : r.status === 'ok' ? 'ok' : 'bad'" aria-hidden="true"></span>
                <div class="grow">
                  <span class="t">
                    {{ r.mode === 'full' ? '全量' : '增量' }}采集 ·
                    <span class="mono">+{{ r.added }}</span> 新增 · <span class="mono">{{ r.updated }}</span> 更新
                  </span>
                  <span class="d">{{ time(r.startedAt) }} · {{ r.pages }} 页 · 耗时 {{ duration(r) }}</span>
                  <span v-if="r.error" class="d bad wrap">{{ r.error }}</span>
                </div>
                <span v-if="r.status === 'running'" class="badge accent">进行中</span>
                <span v-else-if="r.status === 'ok'" class="badge ok">完成</span>
                <span v-else class="badge bad">失败</span>
              </li>
              <li v-if="!selRuns.length" class="lrow faint">最近的采集日志里没有这个源</li>
            </ul>
          </div>
        </section>
        <div v-else-if="sources.length" class="panel panel-b faint">从左边选一个采集源查看详情。</div>
      </div>
    </div>

    <!-- 新增 / 编辑 -->
    <div v-if="formOpen" class="modal" @click.self="formOpen = false">
      <form class="dialog card" aria-labelledby="form-title" @submit.prevent="submitForm">
        <h2 id="form-title" class="title-serif">{{ form.id ? '编辑采集源' : '添加采集源' }}</h2>
        <label class="field">名称<input v-model="form.name" class="input" required maxlength="40" /></label>
        <label class="field">
          接口地址
          <input v-model="form.apiUrl" class="input mono" required type="url" placeholder="https://example.com/api.php/provide/vod" />
        </label>
        <label class="field">
          备用接口地址（可选，每行一个，最多 5 个；主地址失败时依次尝试）
          <textarea v-model="form.backupText" class="input mono" rows="2" placeholder="https://backup.example.com/api.php/provide/vod" />
        </label>
        <div class="two">
          <label class="field">
            数据格式
            <select v-model="form.format" class="input">
              <option value="json">JSON</option>
              <option value="xml">XML</option>
            </select>
          </label>
          <label class="field">权重（0–1000）<input v-model.number="form.weight" class="input mono" type="number" min="0" max="1000" /></label>
        </div>
        <label class="field">请求间隔（毫秒，防止被源站封禁）<input v-model.number="form.requestIntervalMs" class="input mono" type="number" min="0" max="60000" step="100" /></label>
        <label class="field">
          额外请求头（可选，每行一个，如 User-Agent: xxx）
          <textarea v-model="form.headersText" class="input mono" rows="2" />
        </label>
        <label class="check"><input v-model="form.enabled" type="checkbox" /> 启用</label>
        <label class="check"><input v-model="form.adFilter" type="checkbox" /> 去广告（播放时经服务端代理过滤 m3u8 插播广告）</label>
        <p v-if="formError" class="error-box" role="alert">{{ formError }}</p>
        <div class="row end">
          <button type="button" class="btn ghost" @click="formOpen = false">取消</button>
          <button type="submit" class="btn primary" :disabled="saving">{{ saving ? '保存中…' : '保存' }}</button>
        </div>
      </form>
    </div>

    <!-- 分类绑定 -->
    <div v-if="catSource" class="modal" @click.self="closeCategories" @keydown.esc="onCatEsc">
      <div class="dialog card cat-dialog" role="dialog" aria-labelledby="cat-title">
        <header class="cat-head">
          <div class="row between">
            <h2 id="cat-title" class="title-serif">{{ catName }} · 分类绑定</h2>
            <button type="button" class="btn small ghost" @click="reloadRemoteCategories">重新拉取分类</button>
          </div>
          <p class="faint">只有绑定了本站分类的源分类才会被采集。已按名称自动猜测，伦理、福利类默认不采集。改成不采集后，之前采到的条目保存时可以一并移除。</p>
          <div v-if="catRows.length" class="cat-tools">
            <input v-model="catQuery" class="input sm cat-search" type="search" placeholder="搜索分类名或编号" aria-label="搜索分类" />
            <div class="row cat-filters" role="group" aria-label="按绑定状态筛选">
              <button
                v-for="f in catFilters"
                :key="f.key"
                type="button"
                class="chip"
                :class="{ on: catFilter === f.key }"
                :aria-pressed="catFilter === f.key"
                @click="catFilter = f.key"
              >
                {{ f.label }} <span class="mono cnt">{{ f.count }}</span>
              </button>
            </div>
          </div>
        </header>

        <div class="cat-body">
          <section v-for="g in visibleCatGroups" :key="g.key" class="cat-group">
            <label v-if="g.parent" class="cat-parent" :class="{ skip: g.parent.categoryId == null, dirty: catDirty(g.parent) }">
              <span class="cat-name">
                <strong>{{ g.parent.remoteName }}</strong>
                <span class="faint mono">#{{ g.parent.remoteTypeId }}</span>
                <span v-if="g.parent.collected" class="collected mono" :class="{ warn: g.parent.categoryId == null }" :title="g.parent.categoryId == null ? '已设为不采集，保存时可以一并移除' : undefined">已采集 {{ g.parent.collected }}</span>
              </span>
              <select v-model="g.parent.categoryId" class="input sm">
                <option :value="null">不采集</option>
                <option v-for="c in siteCategories" :key="c.id" :value="c.id">{{ c.name }}</option>
              </select>
            </label>
            <div v-else class="cat-parent"><strong>其他</strong><span class="faint">父分类不在列表里</span></div>

            <template v-if="g.visible.length">
              <div class="cat-sub row between">
                <span class="faint">{{ g.visible.length }} 个子类</span>
                <select class="input sm bulk" :aria-label="`把这 ${g.visible.length} 个子类全部设为`" @change="bulkSetCategory(g.visible, $event)">
                  <option value="">全部设为…</option>
                  <option value="skip">不采集</option>
                  <option v-for="c in siteCategories" :key="c.id" :value="c.id">{{ c.name }}</option>
                </select>
              </div>
              <div class="cat-grid">
                <label v-for="r in g.visible" :key="r.remoteTypeId" class="cat-cell" :class="{ skip: r.categoryId == null, dirty: catDirty(r) }">
                  <span class="cat-name">
                    <span class="nm">{{ r.remoteName }}</span>
                    <span class="faint mono">#{{ r.remoteTypeId }}</span>
                    <span v-if="r.collected" class="collected mono" :class="{ warn: r.categoryId == null }" :title="r.categoryId == null ? '已设为不采集，保存时可以一并移除' : undefined">已采集 {{ r.collected }}</span>
                  </span>
                  <select v-model="r.categoryId" class="input sm">
                    <option :value="null">不采集</option>
                    <option v-for="c in siteCategories" :key="c.id" :value="c.id">{{ c.name }}</option>
                  </select>
                </label>
              </div>
            </template>
          </section>
          <p v-if="!catRows.length" class="faint">还没有拉取到分类，点击右上角“重新拉取分类”。</p>
          <p v-else-if="!visibleCatGroups.length" class="faint">没有符合条件的分类。</p>
        </div>

        <footer class="cat-foot">
          <span class="faint">
            已绑定 <b class="mono">{{ catBound }}</b> / {{ catRows.length }}
            <template v-if="catChanged"> · <span class="changed">改动 {{ catChanged }} 处</span></template>
          </span>
          <div class="row">
            <button type="button" class="btn ghost" @click="closeCategories">取消</button>
            <button type="button" class="btn primary" :disabled="catSaving" @click="saveCategories">保存</button>
          </div>
        </footer>
      </div>
    </div>
  </div>
</template>

<style scoped>
code { font-family: var(--mono); color: var(--accent); }
.empty-src p { margin: 0 0 6px; }
.nowrap { white-space: nowrap; }
.num { text-align: right; }
.warnc, .table td.warn { color: var(--warn); }
.cnt { font-size: 12px; color: var(--text-3); }
.chips { gap: 4px; }
.chips .chip { font-size: 13px; gap: 6px; }
.list-search { width: 180px; }
@media (max-width: 640px) { .list-search { width: 100%; } }

/* 源列表：整行可点，选中行左侧一条强调色 */
.src-table td { vertical-align: middle; }
.src-table tbody tr { cursor: pointer; }
.src-table tbody tr:hover td { background: rgb(244 239 230 / 0.03); }
.src-table tbody tr.sel td { background: rgb(242 166 59 / 0.06); }
.src-table tbody tr.sel td:first-child { box-shadow: inset 3px 0 0 var(--accent); }
.src-table tbody tr.off .src-name, .src-table tbody tr.off .score { opacity: 0.55; }
.src-cell { display: grid; grid-template-columns: 8px minmax(0, 1fr); column-gap: 10px; align-items: center; min-width: 200px; }
.src-cell .host { grid-column: 2; font-size: 12px; color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.src-name { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; }
.name-btn { background: none; border: 0; padding: 0; color: var(--text); font: inherit; font-weight: 600; cursor: pointer; text-align: left; }
.name-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 3px; }
.score { display: inline-flex; align-items: center; gap: 8px; }
.score .bar { width: 64px; }
.formula { margin: 0; padding: 10px 18px 14px; font-size: 12px; border-top: 1px solid var(--line-soft); }
.err { color: var(--bad-text); font-size: 12px; max-width: 260px; overflow-wrap: anywhere; }

/* 详情 */
/* 左右等高：左栏跟右边详情一样高，采集日志占满剩下的高度、自己滚动，不再一路拖到底 */
.src-cols { align-items: stretch; }
.src-cols > .col-main { display: flex; flex-direction: column; gap: 18px; }
.runs-panel { flex: 1 1 0; min-height: 320px; display: flex; flex-direction: column; }
.runs-panel .table-wrap { flex: 1 1 0; min-height: 0; overflow: auto; }
.runs-table th { white-space: nowrap; }
.runs-table thead th { position: sticky; top: 0; z-index: 1; background: var(--surface); }
.detail { overflow: hidden; position: sticky; top: 72px; }
@media (max-width: 1100px) {
  .detail { position: static; }
  .runs-panel { flex: none; min-height: 0; }
  .runs-panel .table-wrap { flex: none; max-height: 420px; }
}
.d-head { display: grid; gap: 6px; padding: 16px 18px 14px; }
.d-title { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.d-title h2 { margin: 0; font-size: 18px; font-weight: 700; }
.d-url { font-size: 12px; color: var(--text-3); overflow-wrap: anywhere; }
.d-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.d-tabs { padding: 0 10px; }
.d-body { display: grid; gap: 16px; }
.d-h3 { margin: 0 0 6px; font-size: 13px; font-weight: 600; color: var(--text-2); }
.grow-n { flex: 1 1 auto; min-width: 0; display: grid; gap: 2px; }
.notice .dot { margin-top: 7px; }

.test { padding: 10px 12px; border-radius: 10px; background: var(--surface-2); font-size: 13px; }
.test.ok { color: var(--ok-text); }
.test.bad { color: var(--bad-text); }
.sample { margin: 6px 0 0; padding-left: 18px; color: var(--text); }

.score-big { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 18px; align-items: start; }
.score-big .k, .uptime .k { color: var(--text-2); font-size: 12px; }
.score-big .v { font-size: 34px; font-weight: 600; line-height: 1.2; font-variant-numeric: tabular-nums; }
.score-big .v.ok { color: var(--ok); }
.score-big .v.warn { color: var(--warn); }
.score-big .v.bad { color: var(--bad); }
.parts { display: grid; gap: 6px; }
.part { display: grid; grid-template-columns: minmax(96px, auto) minmax(40px, 1fr) 40px; align-items: center; gap: 10px; font-size: 12px; color: var(--text-2); }
.part .pv { text-align: right; color: var(--text); }
.score-big > p { margin: 0; font-size: 13px; }

.uptime { display: grid; gap: 6px; }
.uptime .k { display: flex; justify-content: space-between; }
.uptime .k .mono { color: var(--text); }
.cells { display: grid; grid-template-columns: repeat(24, 1fr); gap: 3px; }
.cells i { height: 22px; border-radius: 3px; background: var(--line); }
.cells i.ok { background: #2f6b4f; }
.cells i.warn { background: #8a7631; }
.cells i.bad { background: var(--bad); }

.facts { margin: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1px; background: var(--line-soft); border: 1px solid var(--line-soft); border-radius: 10px; overflow: hidden; }
.facts > div { background: var(--surface); padding: 8px 12px; display: grid; gap: 1px; }
.facts dt { font-size: 12px; color: var(--text-3); }
.facts dd { margin: 0; font-size: 13px; }

.layers .lrow { align-items: flex-start; }
.layers .dot { margin-top: 7px; }
.lf { font-weight: 400; font-size: 12px; }
.lt { font-size: 12px; white-space: nowrap; }
.lrow .d.wrap { white-space: normal; overflow-wrap: anywhere; }
.lrow .d.mono { font-size: 12px; }
.log { padding: 10px 12px; border-radius: 8px; background: var(--bg); border: 1px solid var(--line); font-size: 12px; line-height: 1.7; max-height: 200px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.log.tall { max-height: 420px; }
.log .bad { color: var(--bad-text); }
.log .brk { color: var(--warn); }

/* 弹窗：新增/编辑、分类绑定 */
.modal { position: fixed; inset: 0; z-index: 40; background: rgb(0 0 0 / 0.65); backdrop-filter: blur(6px); display: grid; place-items: center; padding: 20px; }
.dialog { width: min(520px, 100%); max-height: calc(100vh - 40px); overflow: auto; padding: 24px; display: grid; gap: 14px; border-radius: var(--r-lg); box-shadow: var(--shadow-lg), var(--rim); }
.dialog h2 { margin: 0; font-size: 20px; }
.dialog p { margin: 0; font-size: 13px; }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.end { justify-content: flex-end; }
.between { justify-content: space-between; }
/* 分类绑定：头尾固定，只有中间滚动；子类按顶级分类分组、多列排 */
.cat-dialog { width: min(1000px, 100%); display: flex; flex-direction: column; gap: 0; padding: 0; overflow: hidden; }
.cat-head { display: grid; gap: 10px; padding: 20px 24px 14px; border-bottom: 1px solid var(--line); }
.cat-tools { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.cat-search { flex: 0 1 240px; }
.cat-filters { gap: 4px; }
.cat-filters .chip { font-size: 13px; gap: 6px; }
.cat-body { flex: 1; min-height: 0; overflow: auto; padding: 16px 24px 20px; display: grid; gap: 18px; align-content: start; }
.cat-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 24px; border-top: 1px solid var(--line); background: var(--surface); font-size: 13px; }
.cat-foot b { color: var(--text); font-weight: 600; }
.cat-foot .changed { color: var(--accent); }
.cat-group { display: grid; gap: 8px; }
.cat-parent { display: grid; grid-template-columns: minmax(0, 1fr) 140px; align-items: center; gap: 12px; padding: 8px 8px 8px 12px; border-radius: 8px; background: var(--surface-2); font-size: 15px; }
div.cat-parent { display: flex; gap: 10px; }
div.cat-parent .faint { font-size: 12px; }
.cat-sub { padding: 0 2px; font-size: 12px; gap: 8px; }
.cat-sub .bulk { width: auto; min-height: 28px; font-size: 12px; color: var(--text-2); background-color: transparent; }
.cat-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 6px; }
.cat-cell { display: grid; grid-template-columns: minmax(0, 1fr) 96px; align-items: center; gap: 8px; padding: 4px 4px 4px 12px; border-radius: 8px; border: 1px solid var(--line); font-size: 14px; }
.cat-cell:hover { border-color: var(--text-3); }
.cat-name { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; min-width: 0; }
.cat-name .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cat-name .mono { font-size: 11px; }
.collected { font-size: 11px; color: var(--text-3); }
.collected.warn { color: var(--warn); }
/* 不采集的行压暗；改动过还没保存的行左侧标一条强调色 */
.skip .cat-name strong, .skip .cat-name .nm, .skip select { color: var(--text-3); }
.cat-cell.skip { border-style: dashed; }
.dirty { box-shadow: inset 3px 0 0 var(--accent); }
@media (max-width: 640px) {
  .cat-head, .cat-body, .cat-foot { padding-left: 16px; padding-right: 16px; }
  .cat-search { flex: 1 1 100%; }
  .two { grid-template-columns: 1fr; }
}
</style>
