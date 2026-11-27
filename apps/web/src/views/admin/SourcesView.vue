<script setup lang="ts">
import type { Category, CollectRun, HealthCheckRow, SourceHealth, SourceHealthDetail, SourceSummary, SourceTestResult } from '@vodhub/shared';
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../../api.ts';
import SourceCategoryModal from '../../components/admin/SourceCategoryModal.vue';
import SourceFormModal from '../../components/admin/SourceFormModal.vue';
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
  if (fromQuery && route.query.cat && sources.value.some((s) => s.id === fromQuery)) openCategories(fromQuery);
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

// ---------- 新增 / 编辑弹窗 ----------
const formOpen = ref(false);
const editingSource = ref<SourceSummary | null>(null);

function openForm(s?: SourceSummary) {
  editingSource.value = s ?? null;
  formOpen.value = true;
}

async function onFormSaved(createdId: number | null) {
  formOpen.value = false;
  if (createdId != null) {
    await refresh();
    await select(createdId, false);
    openCategories(createdId);
  }
  await refreshAll();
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

// ---------- 分类绑定弹窗 ----------
const catSource = ref<number | null>(null);
const catName = computed(() => sources.value.find((s) => s.id === catSource.value)?.name ?? '');
function openCategories(id: number) {
  catSource.value = id;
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

    <SourceFormModal :open="formOpen" :source="editingSource" @close="formOpen = false" @saved="onFormSaved" @flash="flash" />
    <SourceCategoryModal :source-id="catSource" :source-name="catName" :site-categories="siteCategories" @close="catSource = null" @saved="refreshAll" @flash="flash" />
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
</style>
