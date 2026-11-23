<script setup lang="ts">
import type { Category, CollectRun, HealthCheckRow, SourceCategory, SourceHealth, SourceHealthDetail, SourceSummary, SourceTestResult } from '@vodhub/shared';
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api, type SourceInput } from '../../api.ts';
import AdminNav from '../../components/AdminNav.vue';
import SectionLayout, { type SectionItem, type SectionTone } from '../../components/SectionLayout.vue';

const route = useRoute();
const sources = ref<SourceSummary[]>([]);
const runs = ref<CollectRun[]>([]);
const siteCategories = ref<Category[]>([]);
const error = ref('');
const toast = ref('');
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
  }
}

const anyRunning = computed(() => sources.value.some((s) => s.running));

onMounted(async () => {
  siteCategories.value = await api.categories().catch(() => []);
  await refresh();
  // 从仪表盘的待处理事项跳过来时直接展开对应源的健康详情
  const fromQuery = Number(route.query.id);
  if (fromQuery && sources.value.some((s) => s.id === fromQuery)) {
    await openHealth(fromQuery);
    await nextTick();
    layout.value?.go(`src-${fromQuery}`);
  }
  // 有采集任务在跑时每 2 秒刷新一次进度
  pollTimer = setInterval(() => {
    if (anyRunning.value) void refresh();
  }, 2000);
});
onBeforeUnmount(() => {
  clearInterval(pollTimer);
  clearTimeout(toastTimer);
});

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
      await openCategories(id);
    }
    formOpen.value = false;
    await refresh();
  } catch (e) {
    formError.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}

async function toggle(s: SourceSummary) {
  await api.admin.updateSource(s.id, { enabled: !s.enabled });
  await refresh();
}

async function remove(s: SourceSummary) {
  if (!confirm(`删除采集源「${s.name}」？只来自这个源的 ${s.videoCount} 条影片也会被删除，此操作不能撤销。`)) return;
  await api.admin.deleteSource(s.id);
  flash(`已删除 ${s.name}`);
  await refresh();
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
    healthDetail.value = await api.admin.sourceHealth(id);
  } catch (e) {
    flash((e as Error).message);
  }
}
function toggleHealth(id: number) {
  if (healthOpen.value === id) healthOpen.value = null;
  else void openHealth(id);
}

async function probe(s: SourceSummary) {
  probing.value = s.id;
  try {
    const r = await api.admin.probeSource(s.id);
    const play = r.play.length ? ` · 播放 ${r.play.filter((p) => p.ok).length}/${r.play.length}` : '';
    flash(`${s.name}：接口${r.api.ok ? '正常' : '失败'}${play}`);
    await Promise.all([refresh(), openHealth(s.id)]);
  } catch (e) {
    flash((e as Error).message);
  } finally {
    probing.value = null;
  }
}

async function resetBreaker(s: SourceSummary) {
  await api.admin.resetSource(s.id);
  flash(`${s.name}：已手动恢复`);
  await Promise.all([refresh(), openHealth(s.id)]);
}

async function checkAll() {
  checkingAll.value = true;
  try {
    const t = await api.admin.runTask('health-api', true);
    flash(t.lastError ?? t.lastResult ?? '检测完成');
    await refresh();
    if (healthOpen.value) await openHealth(healthOpen.value);
  } catch (e) {
    flash((e as Error).message);
  } finally {
    checkingAll.value = false;
  }
}

const STATUS_TEXT: Record<SourceHealth['status'], string> = { healthy: '健康', degraded: '降级', down: '不可用', unknown: '未检测' };
const STATUS_CLASS: Record<SourceHealth['status'], string> = { healthy: 'ok', degraded: 'warn', down: 'bad', unknown: '' };
const statusText = (h: SourceHealth) => (h.breaker === 'open' ? '熔断' : h.breaker === 'half_open' ? '半开' : STATUS_TEXT[h.status]);
const statusClass = (h: SourceHealth) => (h.breaker !== 'closed' ? 'bad' : STATUS_CLASS[h.status]);
const cooldownOf = (openCount: number) => Math.min(10 * 2 ** Math.max(0, openCount - 1), 360);
const minutesUntil = (iso: string | null) => (iso ? Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 60000)) : 0);
const pct = (x: number) => `${Math.round(x * 100)}%`;
const LAYER_TAG: Record<HealthCheckRow['layer'], string> = { api: 'API ', play: 'PLAY', breaker: 'BRKR' };
const clock = (iso: string) => new Date(iso).toLocaleTimeString('zh-CN', { hour12: false });
const playDot = (p: SourceHealthDetail['layers']['play']) => (!p.total ? '' : p.ok === p.total ? 'ok' : p.ok ? 'warn' : 'bad');
const userDot = (u: SourceHealthDetail['layers']['user']) => (u.demotedLines ? 'bad' : u.fails24h ? 'warn' : 'ok');

// ---------- 分组导航 ----------
const layout = ref<InstanceType<typeof SectionLayout> | null>(null);
const toneOf = (h: SourceHealth): SectionTone => (statusClass(h) || 'off') as SectionTone;
/** 左侧导航：每个源一项，带健康状态；最后是采集日志 */
const sections = computed<SectionItem[]>(() => {
  const list: SectionItem[] = sources.value.map((s) => ({
    id: `src-${s.id}`,
    label: s.name,
    ...(s.running
      ? { status: '采集中', tone: 'ok' as const }
      : !s.enabled
        ? { status: '已停用', tone: 'off' as const }
        : { status: statusText(s.health), tone: toneOf(s.health) }),
  }));
  const running = runs.value.filter((r) => r.status === 'running').length;
  const last = runs.value[0];
  list.push({
    id: 'sec-runs',
    label: '采集日志',
    ...(running
      ? { status: `${running} 个进行中`, tone: 'ok' as const }
      : last
        ? { status: last.status === 'error' ? '最近一次失败' : ago(last.startedAt), tone: last.status === 'error' ? ('bad' as const) : ('off' as const) }
        : { status: '暂无', tone: 'off' as const }),
  });
  return list;
});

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
    await refresh();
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
  <div class="container page">
    <AdminNav />
    <div class="head">
      <div>
        <h1 class="title-serif">采集源与健康</h1>
        <p class="faint">兼容苹果 CMS v10 接口（…/api.php/provide/vod）。只采集 m3u8 线路；同名同年份的影片会自动合并。</p>
        <p class="faint formula">健康分 = 0.4 可用率(24h) + 0.25 速度 + 0.15 响应时间 + 0.1 新鲜度 + 0.1 × (1 − 用户失败率)；≥70 健康，40–70 降级，&lt;40 不可用</p>
      </div>
      <div class="row">
        <button type="button" class="btn" :disabled="checkingAll" @click="checkAll">{{ checkingAll ? '检测中…' : '全部源健康检测' }}</button>
        <button type="button" class="btn primary" @click="openForm()">添加采集源</button>
      </div>
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="toast" class="toast" role="status">{{ toast }}</p>

    <SectionLayout ref="layout" :sections="sections" label="采集源" :width="1060">
      <div v-if="!sources.length && !error" class="card empty">
        <p>还没有采集源。</p>
        <p class="faint">本地演示可以先运行 <code>pnpm mock:cms</code>，然后添加 http://127.0.0.1:8790/a/api.php/provide/vod</p>
      </div>

      <article v-for="s in sources" :id="`src-${s.id}`" :key="s.id" class="src card" :class="{ off: !s.enabled }">
        <div class="src-main">
          <div class="row title-row">
            <strong class="name">{{ s.name }}</strong>
            <span class="badge" :class="statusClass(s.health)">{{ statusText(s.health) }}</span>
            <span v-if="s.running" class="badge accent">采集中</span>
            <span v-else-if="!s.enabled" class="badge">已停用</span>
            <span class="badge mono" title="权重越高，播放时越优先">权重 {{ s.weight }}</span>
            <span v-if="!s.adFilter" class="badge" title="这个源的播放地址不经去广告代理">不去广告</span>
          </div>
          <div class="faint url mono">{{ s.apiUrl }}</div>
          <div class="row stats">
            <span><span class="mono">{{ s.videoCount }}</span> 部影片</span>
            <span :class="{ warn: s.categoriesMapped === 0 }">分类已绑定 <span class="mono">{{ s.categoriesMapped }}/{{ s.categoriesTotal }}</span></span>
            <span class="faint">上次采集 {{ ago(s.lastCollectedAt) }}</span>
          </div>
          <div class="row stats">
            <span class="score" :title="s.health.score == null ? '还没有检测数据' : `健康分 ${s.health.score}`">
              健康分
              <span class="bar" aria-hidden="true"><i :class="statusClass(s.health)" :style="{ width: `${s.health.score ?? 0}%` }"></i></span>
              <span class="mono">{{ s.health.score ?? '—' }}</span>
            </span>
            <span>接口 <span class="mono">{{ s.health.apiLatencyMs != null ? `${s.health.apiLatencyMs}ms` : '—' }}</span></span>
            <span :class="{ warn: s.health.stale }">最新数据 {{ ago(s.health.latestDataAt) }}{{ s.health.stale ? '（停更）' : '' }}</span>
            <span v-if="s.health.consecutiveFails > 0 && s.health.breaker === 'closed'" class="warn">连续失败 {{ s.health.consecutiveFails }} 次</span>
            <button type="button" class="linkbtn" :aria-expanded="healthOpen === s.id" @click="toggleHealth(s.id)">
              {{ healthOpen === s.id ? '收起健康详情' : '健康详情' }}
            </button>
          </div>
          <div v-if="testResult?.id === s.id" class="test" :class="testResult.result.ok ? 'ok' : 'bad'">
            <template v-if="testResult.result.ok">
              连接正常 · <span class="mono">{{ testResult.result.latencyMs }}ms</span> · {{ testResult.result.categories }} 个分类 · 共
              <span class="mono">{{ testResult.result.total }}</span> 条
              <ul class="sample">
                <li v-for="x in testResult.result.sample" :key="x.title">
                  {{ x.title }} <span class="faint">线路 {{ x.lines }}，其中 m3u8 {{ x.hlsLines }}</span>
                </li>
              </ul>
            </template>
            <template v-else>连接失败：{{ testResult.result.error }}</template>
          </div>
        </div>
        <div class="src-actions">
          <button type="button" class="btn small" :disabled="probing === s.id" @click="probe(s)">{{ probing === s.id ? '探测中…' : '立即探测' }}</button>
          <button type="button" class="btn small" :disabled="testing === s.id" @click="test(s)">{{ testing === s.id ? '测试中…' : '测试' }}</button>
          <button type="button" class="btn small" @click="openCategories(s.id)">分类绑定</button>
          <button type="button" class="btn small" :disabled="s.running" @click="collect(s, 'incremental')">增量采集</button>
          <button type="button" class="btn small" :disabled="s.running" @click="collect(s, 'full')">全量采集</button>
          <button type="button" class="btn small ghost" @click="openForm(s)">编辑</button>
          <button type="button" class="btn small ghost" @click="toggle(s)">{{ s.enabled ? '停用' : '启用' }}</button>
          <button type="button" class="btn small ghost danger" @click="remove(s)">删除</button>
        </div>

        <section v-if="healthOpen === s.id" class="health" :aria-label="`${s.name} 健康详情`">
          <div v-if="s.health.breaker !== 'closed'" class="breaker">
            <div>
              <strong>{{ s.health.breaker === 'open' ? '熔断中（open）' : '半开（half-open）' }}</strong>
              连续 {{ s.health.consecutiveFails }} 次失败 · 冷却时长 {{ cooldownOf(s.health.openCount) }} 分钟（第 {{ s.health.openCount }} 次熔断{{
                s.health.openCount > 1 ? '，冷却加倍' : ''
              }}） ·
              {{ s.health.breaker === 'open' ? `${minutesUntil(s.health.openUntil)} 分钟后进入半开探测` : '下一次检测即为探测' }}
            </div>
            <div class="faint">熔断期间暂停定时采集，播放时这个源排在最后。</div>
            <div class="row">
              <button type="button" class="btn small" :disabled="probing === s.id" @click="probe(s)">立即探测</button>
              <button type="button" class="btn small ghost" @click="resetBreaker(s)">手动恢复</button>
            </div>
          </div>

          <p v-if="!healthDetail" class="faint">加载中…</p>
          <template v-else>
            <div class="layers">
              <div class="layer">
                <div class="lh">
                  <span class="dot" :class="healthDetail.layers.api ? (healthDetail.layers.api.ok ? 'ok' : 'bad') : ''"></span>接口层
                  <span class="faint">每 5 分钟</span>
                </div>
                <div class="ld mono">{{ healthDetail.layers.api?.detail ?? '尚未检测' }}</div>
                <div v-if="healthDetail.layers.api" class="faint lt">{{ ago(healthDetail.layers.api.checkedAt) }}</div>
              </div>
              <div class="layer">
                <div class="lh"><span class="dot" :class="playDot(healthDetail.layers.play)"></span>播放层 <span class="faint">每 30 分钟，抽 3 集</span></div>
                <div class="ld mono">
                  <template v-if="healthDetail.layers.play.total">
                    {{ healthDetail.layers.play.ok }}/{{ healthDetail.layers.play.total }} 成功
                    <template v-if="healthDetail.layers.play.avgSpeedKBps != null"> · 平均 {{ healthDetail.layers.play.avgSpeedKBps }}KB/s</template>
                  </template>
                  <template v-else>尚未检测</template>
                </div>
                <div v-if="healthDetail.layers.play.total && healthDetail.layers.play.ok < healthDetail.layers.play.total" class="ld mono bad-text">
                  {{ healthDetail.layers.play.detail }}
                </div>
                <div v-if="healthDetail.layers.play.at" class="faint lt">{{ ago(healthDetail.layers.play.at) }}</div>
              </div>
              <div class="layer">
                <div class="lh"><span class="dot" :class="userDot(healthDetail.layers.user)"></span>用户层 <span class="faint">播放器实时上报</span></div>
                <div class="ld mono">
                  24h 成功 {{ healthDetail.layers.user.oks24h }} · 失败 {{ healthDetail.layers.user.fails24h }} · 10 分钟内失败 {{ healthDetail.layers.user.fails10m }}
                </div>
                <div v-if="healthDetail.layers.user.demotedLines" class="ld bad-text">{{ healthDetail.layers.user.demotedLines }} 条线路近期多次失败，已排到后面</div>
              </div>
            </div>

            <div v-if="healthDetail.health.parts" class="parts">
              <span>可用率 <b class="mono">{{ pct(healthDetail.health.parts.availability) }}</b></span>
              <span>速度 <b class="mono">{{ pct(healthDetail.health.parts.speed) }}</b></span>
              <span>响应 <b class="mono">{{ pct(healthDetail.health.parts.latency) }}</b></span>
              <span>新鲜度 <b class="mono">{{ pct(healthDetail.health.parts.freshness) }}</b></span>
              <span>用户失败率 <b class="mono">{{ pct(healthDetail.health.parts.userFail) }}</b></span>
            </div>

            <div class="two-col">
              <div>
                <h3>最近检测记录</h3>
                <div class="log mono">
                  <div v-for="c in healthDetail.log" :key="c.id" :class="{ bad: !c.ok && c.layer !== 'breaker', brk: c.layer === 'breaker' }">
                    <span class="faint">{{ clock(c.checkedAt) }}</span>  {{ LAYER_TAG[c.layer] }}  {{ c.detail }}
                  </div>
                  <div v-if="!healthDetail.log.length" class="faint">暂无记录，点“立即探测”检测一次</div>
                </div>
              </div>
              <div>
                <h3>备用域名</h3>
                <div class="log mono">
                  <div v-for="u in s.backupUrls" :key="u">{{ u }}</div>
                  <div v-if="!s.backupUrls.length" class="faint">未设置。主地址失败时会依次尝试备用地址，可在“编辑”里添加。</div>
                </div>
              </div>
            </div>
          </template>
        </section>
      </article>

      <section id="sec-runs" class="card runs" aria-labelledby="runs-title">
        <div class="sh">
          <h2 id="runs-title">采集日志</h2>
          <button type="button" class="btn small ghost" @click="refresh">刷新</button>
        </div>
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr><th>开始时间</th><th>采集源</th><th>模式</th><th>状态</th><th>页数</th><th>新增</th><th>更新</th><th>未变</th><th>跳过</th><th>耗时</th></tr>
            </thead>
            <tbody>
              <tr v-for="r in runs" :key="r.id">
                <td class="mono">{{ time(r.startedAt) }}</td>
                <td>{{ r.sourceName }}</td>
                <td>{{ r.mode === 'full' ? '全量' : '增量' }}</td>
                <td>
                  <span v-if="r.status === 'running'" class="badge accent">进行中</span>
                  <span v-else-if="r.status === 'ok'" class="badge ok">完成</span>
                  <span v-else class="badge bad" :title="r.error ?? ''">失败</span>
                  <div v-if="r.error" class="err">{{ r.error }}</div>
                </td>
                <td class="mono">{{ r.pages }}</td>
                <td class="mono">{{ r.added }}</td>
                <td class="mono">{{ r.updated }}</td>
                <td class="mono">{{ r.unchanged }}</td>
                <td class="mono">{{ r.skipped }}</td>
                <td class="mono">{{ duration(r) }}</td>
              </tr>
              <tr v-if="!runs.length"><td colspan="10" class="faint">暂无记录</td></tr>
            </tbody>
          </table>
        </div>
      </section>
    </SectionLayout>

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
.head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { margin: 0 0 4px; font-size: 28px; }
.head p { margin: 0; font-size: 14px; }
.head .formula { margin-top: 4px; font-size: 12px; }
code { font-family: var(--mono); color: var(--accent); }
.toast { position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); z-index: 50; margin: 0; padding: 10px 16px; border-radius: 8px; background: var(--surface-2); border: 1px solid var(--line); box-shadow: 0 8px 24px rgb(0 0 0 / 0.4); }
.runs { padding: 18px 18px 8px; }
.sh { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 8px; }
.sh h2 { margin: 0; font-size: 17px; }
.empty { padding: 18px; }
.empty p { margin: 0 0 6px; }
.src { display: flex; justify-content: space-between; gap: 20px; padding: 16px 18px; flex-wrap: wrap; }
.src.off { opacity: 0.6; }
.src-main { display: grid; gap: 6px; min-width: 0; flex: 1 1 380px; }
.title-row { gap: 8px; }
.name { font-size: 17px; }
.url { font-size: 12px; overflow-wrap: anywhere; }
.stats { gap: 18px; font-size: 13px; color: var(--text-2); }
.warn { color: var(--warn); }
.src-actions { display: flex; flex-wrap: wrap; gap: 6px; align-content: flex-start; justify-content: flex-end; flex: 0 1 380px; }
.test { margin-top: 6px; padding: 10px 12px; border-radius: 8px; background: var(--surface-2); font-size: 13px; }
.test.ok { color: var(--ok); }
.test.bad { color: var(--bad); }
.sample { margin: 6px 0 0; padding-left: 18px; color: var(--text); }
.err { color: var(--bad); font-size: 12px; max-width: 260px; overflow-wrap: anywhere; }
.modal { position: fixed; inset: 0; z-index: 40; background: rgb(0 0 0 / 0.6); display: grid; place-items: center; padding: 20px; }
.dialog { width: min(520px, 100%); max-height: calc(100vh - 40px); overflow: auto; padding: 24px; display: grid; gap: 14px; }
.dialog.wide { width: min(640px, 100%); }
.dialog h2 { margin: 0; font-size: 22px; }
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
.cat-filters .cnt { font-size: 12px; color: var(--text-3); }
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
}

/* 健康 */
.badge.warn { color: var(--warn); }
.score { display: inline-flex; align-items: center; gap: 8px; }
.bar { width: 80px; height: 6px; border-radius: 3px; background: var(--surface-2); overflow: hidden; }
.bar i { display: block; height: 100%; background: var(--text-3); }
.bar i.ok { background: var(--ok); }
.bar i.warn { background: var(--warn); }
.bar i.bad { background: var(--bad); }
.linkbtn { background: none; border: 0; padding: 0; min-height: 32px; color: var(--accent); cursor: pointer; font-size: 13px; }
.linkbtn:hover { text-decoration: underline; }
.health { flex: 1 1 100%; display: grid; gap: 14px; padding-top: 14px; border-top: 1px solid var(--line); }
.breaker { display: grid; gap: 8px; padding: 12px 14px; border-radius: 8px; background: rgb(232 112 95 / 0.1); border: 1px solid rgb(232 112 95 / 0.35); font-size: 14px; }
.breaker strong { color: var(--bad); margin-right: 6px; }
.breaker .faint { font-size: 13px; }
.layers { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
.layer { padding: 10px 12px; border-radius: 8px; background: var(--surface-2); display: grid; gap: 4px; align-content: start; }
.lh { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 600; }
.lh .faint { font-weight: 400; font-size: 12px; }
.ld { font-size: 12px; color: var(--text-2); overflow-wrap: anywhere; }
.lt { font-size: 12px; }
.bad-text { color: var(--bad); }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--text-3); flex: none; }
.dot.ok { background: var(--ok); }
.dot.warn { background: var(--warn); }
.dot.bad { background: var(--bad); }
.parts { display: flex; flex-wrap: wrap; gap: 6px 18px; font-size: 13px; color: var(--text-2); }
.parts b { color: var(--text); font-weight: 600; }
.two-col { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: 14px; }
@media (max-width: 760px) { .two-col { grid-template-columns: 1fr; } }
.two-col h3 { margin: 0 0 6px; font-size: 14px; }
.log { padding: 10px 12px; border-radius: 8px; background: var(--bg); border: 1px solid var(--line); font-size: 12px; line-height: 1.7; max-height: 260px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.log .bad { color: var(--bad); }
.log .brk { color: var(--warn); }
</style>
