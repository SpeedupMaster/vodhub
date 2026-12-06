<script setup lang="ts">
import type {
  CollectRun,
  HealthCheckRow,
  SourceHealth,
  SourceHealthDetail,
  SourceSummary,
  SourceTestResult,
} from '@vodhub/shared';
import { computed, ref, watch } from 'vue';
import { api } from '../../api.ts';
import { ago } from '../../lib/adminStatus.ts';
import AdminSheet from './AdminSheet.vue';

const props = defineProps<{
  source: SourceSummary | null;
  runs: CollectRun[];
  uptime: { cells: ('ok' | 'warn' | 'bad' | 'none')[]; pct: number | null } | null;
}>();

const emit = defineEmits<{
  close: [];
  edit: [source: SourceSummary];
  categories: [sourceId: number];
  changed: [];
  deleted: [sourceId: number];
  flash: [msg: string];
}>();

type Tab = 'overview' | 'health' | 'runs';
const tab = ref<Tab>('overview');
const healthDetail = ref<SourceHealthDetail | null>(null);
const healthLoading = ref(false);
const testResult = ref<SourceTestResult | null>(null);
const busy = ref<string | null>(null);
const confirmDelete = ref(false);

const sourceRuns = computed(() => (props.source ? props.runs.filter((r) => r.sourceId === props.source!.id) : []));

watch(
  () => props.source?.id,
  (id) => {
    tab.value = 'overview';
    testResult.value = null;
    confirmDelete.value = false;
    healthDetail.value = null;
    if (id != null) void loadHealth(id);
  },
  { immediate: true },
);

async function loadHealth(id: number) {
  healthLoading.value = true;
  try {
    const d = await api.admin.sourceHealth(id);
    if (props.source?.id === id) healthDetail.value = d;
  } catch (e) {
    emit('flash', (e as Error).message);
  } finally {
    healthLoading.value = false;
  }
}

async function probe() {
  if (!props.source) return;
  const s = props.source;
  busy.value = 'probe';
  try {
    const r = await api.admin.probeSource(s.id);
    const play = r.play.length ? ` · 播放 ${r.play.filter((p) => p.ok).length}/${r.play.length}` : '';
    emit('flash', `${s.name}：接口${r.api.ok ? '正常' : '失败'}${play}`);
    emit('changed');
    await loadHealth(s.id);
  } catch (e) {
    emit('flash', (e as Error).message);
  } finally {
    busy.value = null;
  }
}

async function testConn() {
  if (!props.source) return;
  busy.value = 'test';
  try {
    testResult.value = await api.admin.testSource(props.source.id);
  } catch (e) {
    testResult.value = {
      ok: false,
      latencyMs: 0,
      categories: 0,
      total: 0,
      pageCount: 0,
      sample: [],
      error: (e as Error).message,
    };
  } finally {
    busy.value = null;
  }
}

async function resetBreaker() {
  if (!props.source) return;
  const s = props.source;
  busy.value = 'reset';
  try {
    await api.admin.resetSource(s.id);
    emit('flash', `${s.name}：已手动恢复`);
    emit('changed');
    await loadHealth(s.id);
  } catch (e) {
    emit('flash', (e as Error).message);
  } finally {
    busy.value = null;
  }
}

async function collect(mode: 'full' | 'incremental') {
  if (!props.source) return;
  const s = props.source;
  busy.value = mode;
  try {
    await api.admin.collect(s.id, mode, mode === 'incremental' ? 24 : undefined);
    emit('flash', `${s.name}：已开始${mode === 'full' ? '全量' : '增量'}采集`);
    emit('changed');
  } catch (e) {
    emit('flash', (e as Error).message);
  } finally {
    busy.value = null;
  }
}

async function toggleEnabled() {
  if (!props.source) return;
  const s = props.source;
  busy.value = 'toggle';
  try {
    await api.admin.updateSource(s.id, { enabled: !s.enabled });
    emit('flash', `${s.name}：已${s.enabled ? '停用' : '启用'}`);
    emit('changed');
  } catch (e) {
    emit('flash', (e as Error).message);
  } finally {
    busy.value = null;
  }
}

async function doDelete() {
  if (!props.source) return;
  const s = props.source;
  busy.value = 'delete';
  try {
    await api.admin.deleteSource(s.id);
    emit('flash', `已删除 ${s.name}`);
    confirmDelete.value = false;
    emit('deleted', s.id);
  } catch (e) {
    emit('flash', (e as Error).message);
  } finally {
    busy.value = null;
  }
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
const cooldownOf = (openCount: number) => Math.min(10 * 2 ** Math.max(0, openCount - 1), 360);
const minutesUntil = (iso: string | null) =>
  iso ? Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 60000)) : 0;
const CELL_TEXT = { ok: '全部正常', warn: '部分失败', bad: '大部分失败', none: '无检测' } as const;
const LAYER_TAG: Record<HealthCheckRow['layer'], string> = { api: 'API ', play: 'PLAY', breaker: 'BRKR' };
const clock = (iso: string) => new Date(iso).toLocaleTimeString('zh-CN', { hour12: false });
const time = (iso: string) =>
  new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const duration = (r: CollectRun) => {
  const end = r.finishedAt ? new Date(r.finishedAt).getTime() : Date.now();
  return `${Math.max(0, Math.round((end - new Date(r.startedAt).getTime()) / 1000))}s`;
};
const playDot = (p: SourceHealthDetail['layers']['play']) =>
  !p.total ? 'off' : p.ok === p.total ? 'ok' : p.ok ? 'warn' : 'bad';
const userDot = (u: SourceHealthDetail['layers']['user']) => (u.demotedLines ? 'bad' : u.fails24h ? 'warn' : 'ok');
</script>

<template>
  <AdminSheet
    :open="!!source"
    :title="source?.name ?? ''"
    :subtitle="source?.apiUrl ?? ''"
    :width="620"
    @close="emit('close')"
  >
    <template v-if="source" #badge>
      <span class="badge" :class="statusClass(source.health)">{{ statusText(source.health) }}</span>
      <span v-if="source.running" class="badge accent">采集中</span>
      <span v-if="!source.enabled" class="badge line">已停用</span>
    </template>

    <template v-if="source">
      <!-- 内部分段切换 -->
      <div class="seg-tabs" role="tablist" aria-label="源详情分段">
        <button type="button" role="tab" class="seg" :class="{ on: tab === 'overview' }" :aria-selected="tab === 'overview'" @click="tab = 'overview'">概览与操作</button>
        <button type="button" role="tab" class="seg" :class="{ on: tab === 'health' }" :aria-selected="tab === 'health'" @click="tab = 'health'">健康明细</button>
        <button type="button" role="tab" class="seg" :class="{ on: tab === 'runs' }" :aria-selected="tab === 'runs'" @click="tab = 'runs'">
          采集记录 <span class="mono cnt">{{ sourceRuns.length }}</span>
        </button>
      </div>

      <!-- 概览与操作 -->
      <template v-if="tab === 'overview'">
        <div v-if="source.health.breaker !== 'closed'" class="notice bad">
          <div class="n-grow">
            <strong>{{ source.health.breaker === 'open' ? '熔断中' : '半开，等待探测' }}</strong>
            <span class="muted">
              连续 {{ source.health.consecutiveFails }} 次失败 · 冷却 {{ cooldownOf(source.health.openCount) }} 分钟 ·
              {{ source.health.breaker === 'open' ? `${minutesUntil(source.health.openUntil)} 分钟后半开探测` : '下次检测即为探测' }}
            </span>
          </div>
          <button type="button" class="btn small" :disabled="busy === 'reset'" @click="resetBreaker">手动恢复</button>
        </div>

        <div v-if="source.health.stale" class="notice warn">
          <span>超过 48 小时没有新数据（最新 {{ ago(source.health.latestDataAt) }}），源站可能已停更。</span>
        </div>

        <div class="kv-grid">
          <div class="kv">
            <span>健康分</span>
            <b class="mono" :class="statusClass(source.health)">{{ source.health.score ?? '—' }}</b>
          </div>
          <div class="kv">
            <span>接口延迟</span>
            <b class="mono">{{ source.health.apiLatencyMs != null ? `${source.health.apiLatencyMs}ms` : '—' }}</b>
          </div>
          <div class="kv">
            <span>影片 / 分类</span>
            <b class="mono">{{ source.videoCount.toLocaleString() }} · {{ source.categoriesMapped }}/{{ source.categoriesTotal }}</b>
          </div>
          <div class="kv">
            <span>权重 / 间隔</span>
            <b class="mono">{{ source.weight }} · {{ source.requestIntervalMs }}ms</b>
          </div>
          <div class="kv">
            <span>上次采集</span>
            <b>{{ ago(source.lastCollectedAt) }}</b>
          </div>
          <div class="kv">
            <span>格式 / 去广告</span>
            <b>{{ source.format.toUpperCase() }} · {{ source.adFilter ? '开' : '关' }}</b>
          </div>
        </div>

        <div v-if="uptime" class="up-block">
          <div class="up-h">
            <span>过去 24 小时可用率</span>
            <span class="mono">{{ uptime.pct == null ? '—' : `${uptime.pct}%` }}</span>
          </div>
          <div class="up-cells">
            <i v-for="(c, i) in uptime.cells" :key="i" :class="c" :title="`${24 - i} 小时前：${CELL_TEXT[c]}`"></i>
          </div>
        </div>

        <div class="act-row">
          <button type="button" class="btn small primary" :disabled="busy === 'probe'" @click="probe">
            {{ busy === 'probe' ? '探测中…' : '立即探测' }}
          </button>
          <button type="button" class="btn small" :disabled="busy === 'test'" @click="testConn">
            {{ busy === 'test' ? '测试中…' : '测试连接' }}
          </button>
          <button type="button" class="btn small" @click="emit('categories', source.id)">分类绑定</button>
          <button type="button" class="btn small" :disabled="source.running || busy === 'incremental'" @click="collect('incremental')">增量采集</button>
          <button type="button" class="btn small ghost" :disabled="source.running || busy === 'full'" @click="collect('full')">全量采集</button>
          <button type="button" class="btn small ghost" @click="emit('edit', source)">编辑</button>
          <button type="button" class="btn small ghost" :disabled="busy === 'toggle'" @click="toggleEnabled">{{ source.enabled ? '停用' : '启用' }}</button>
        </div>

        <div v-if="testResult" class="test-box" :class="testResult.ok ? 'ok' : 'bad'">
          <template v-if="testResult.ok">
            <div>连接正常 · <span class="mono">{{ testResult.latencyMs }}ms</span> · {{ testResult.categories }} 个分类 · 共 <span class="mono">{{ testResult.total }}</span> 条</div>
            <ul v-if="testResult.sample.length" class="sample">
              <li v-for="x in testResult.sample" :key="x.title">{{ x.title }} <span class="faint">({{ x.hlsLines }}/{{ x.lines }} m3u8)</span></li>
            </ul>
          </template>
          <template v-else>连接失败：{{ testResult.error }}</template>
        </div>

        <div v-if="source.backupUrls.length" class="bk-block">
          <span class="sec-k">备用地址</span>
          <div class="log-box mono">
            <div v-for="u in source.backupUrls" :key="u">{{ u }}</div>
          </div>
        </div>
      </template>

      <!-- 健康明细 -->
      <template v-else-if="tab === 'health'">
        <p v-if="healthLoading && !healthDetail" class="faint">加载健康明细中…</p>
        <template v-else-if="healthDetail">
          <ul class="layer-list">
            <li>
              <span class="dot" :class="healthDetail.layers.api ? (healthDetail.layers.api.ok ? 'ok' : 'bad') : 'off'"></span>
              <div class="l-grow">
                <span class="l-t">接口层 <span class="faint">每 5 分钟</span></span>
                <span class="l-d mono">{{ healthDetail.layers.api?.detail ?? '尚未检测' }}</span>
              </div>
              <span v-if="healthDetail.layers.api" class="faint mono l-time">{{ ago(healthDetail.layers.api.checkedAt) }}</span>
            </li>
            <li>
              <span class="dot" :class="playDot(healthDetail.layers.play)"></span>
              <div class="l-grow">
                <span class="l-t">播放层 <span class="faint">每 30 分钟抽 3 集</span></span>
                <span class="l-d mono">
                  <template v-if="healthDetail.layers.play.total">
                    {{ healthDetail.layers.play.ok }}/{{ healthDetail.layers.play.total }} 成功
                    <template v-if="healthDetail.layers.play.avgSpeedKBps != null"> · 平均 {{ healthDetail.layers.play.avgSpeedKBps }}KB/s</template>
                  </template>
                  <template v-else>尚未检测</template>
                </span>
                <span v-if="healthDetail.layers.play.total && healthDetail.layers.play.ok < healthDetail.layers.play.total" class="l-d mono bad">
                  {{ healthDetail.layers.play.detail }}
                </span>
              </div>
              <span v-if="healthDetail.layers.play.at" class="faint mono l-time">{{ ago(healthDetail.layers.play.at) }}</span>
            </li>
            <li>
              <span class="dot" :class="userDot(healthDetail.layers.user)"></span>
              <div class="l-grow">
                <span class="l-t">用户层 <span class="faint">播放器实时上报</span></span>
                <span class="l-d mono">
                  24h 成功 {{ healthDetail.layers.user.oks24h }} · 失败 {{ healthDetail.layers.user.fails24h }} · 10m 失败 {{ healthDetail.layers.user.fails10m }}
                </span>
              </div>
            </li>
          </ul>
          <div class="bk-block">
            <span class="sec-k">最近检测日志</span>
            <div class="log-box mono tall">
              <div v-for="c in healthDetail.log" :key="c.id" :class="{ bad: !c.ok && c.layer !== 'breaker', brk: c.layer === 'breaker' }">
                <span class="faint">{{ clock(c.checkedAt) }}</span> {{ LAYER_TAG[c.layer] }} {{ c.detail }}
              </div>
              <div v-if="!healthDetail.log.length" class="faint">暂无记录，点「立即探测」检测一次。</div>
            </div>
          </div>
        </template>
      </template>

      <!-- 采集记录 -->
      <template v-else>
        <ul class="layer-list">
          <li v-for="r in sourceRuns" :key="r.id">
            <span class="dot" :class="r.status === 'running' ? 'run' : r.status === 'ok' ? 'ok' : 'bad'"></span>
            <div class="l-grow">
              <span class="l-t">
                {{ r.mode === 'full' ? '全量' : '增量' }}采集 ·
                <span class="mono">+{{ r.added }}</span> 新增 · <span class="mono">{{ r.updated }}</span> 更新
              </span>
              <span class="l-d">{{ time(r.startedAt) }} · {{ r.pages }} 页 · 耗时 {{ duration(r) }}</span>
              <span v-if="r.error" class="l-d bad">{{ r.error }}</span>
            </div>
            <span class="badge" :class="r.status === 'running' ? 'accent' : r.status === 'ok' ? 'ok' : 'bad'">
              {{ r.status === 'running' ? '进行中' : r.status === 'ok' ? '完成' : '失败' }}
            </span>
          </li>
          <li v-if="!sourceRuns.length" class="faint">最近采集记录里没有这个源。</li>
        </ul>
      </template>
    </template>

    <template v-if="source && confirmDelete" #banner>
      <div class="inline-confirm" role="alert">
        <span class="ic-text">确定删除「{{ source.name }}」？仅来自此源的 {{ source.videoCount }} 部影片也会一并删除，无法撤销。</span>
        <div class="ic-acts">
          <button type="button" class="btn small ghost" @click="confirmDelete = false">取消</button>
          <button type="button" class="btn small danger" :disabled="busy === 'delete'" @click="doDelete">
            {{ busy === 'delete' ? '删除中…' : '确认删除' }}
          </button>
        </div>
      </div>
    </template>

    <template v-if="source" #footer>
      <button v-if="!confirmDelete" type="button" class="btn small ghost danger" @click="confirmDelete = true">删除此源</button>
      <span v-else class="faint" style="font-size: 12px">请在上方确认删除</span>
      <button type="button" class="btn small ghost" @click="emit('close')">关闭</button>
    </template>
  </AdminSheet>
</template>

<style scoped>
.seg-tabs {
  display: inline-flex;
  gap: 3px;
  padding: 3px;
  border-radius: 10px;
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
  justify-self: start;
}
.seg {
  min-height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: 7px;
  background: none;
  color: var(--text-2);
  font-size: 13px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.seg.on { background: var(--surface-3); color: var(--accent-text); font-weight: 600; }
.seg .cnt { font-size: 11.5px; opacity: 0.8; }

.notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 11px 14px;
  border-radius: var(--radius);
  font-size: 13px;
}
.notice.bad { background: rgb(240 110 110 / 0.1); border: 1px solid rgb(240 110 110 / 0.28); }
.notice.warn { background: rgb(234 185 73 / 0.09); border: 1px solid rgb(234 185 73 / 0.25); color: var(--warn); }
.n-grow { display: grid; gap: 2px; min-width: 0; }

.kv-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  background: var(--line-soft);
  border: 1px solid var(--line-soft);
  border-radius: var(--radius);
  overflow: hidden;
}
.kv {
  background: var(--surface-0);
  padding: 10px 12px;
  display: grid;
  gap: 2px;
}
.kv span { font-size: 11.5px; color: var(--text-3); }
.kv b { font-size: 13.5px; font-weight: 600; }
.kv b.ok { color: var(--ok-text); }
.kv b.warn { color: var(--warn); }
.kv b.bad { color: var(--bad-text); }
@media (max-width: 560px) {
  .kv-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

.up-block { display: grid; gap: 6px; }
.up-h { display: flex; justify-content: space-between; font-size: 12px; color: var(--text-2); }
.up-cells { display: grid; grid-template-columns: repeat(24, 1fr); gap: 3px; }
.up-cells i { height: 18px; border-radius: 3px; background: var(--surface-2); }
.up-cells i.ok { background: var(--ok); }
.up-cells i.warn { background: var(--warn); }
.up-cells i.bad { background: var(--bad); }

.act-row { display: flex; flex-wrap: wrap; gap: 8px; }

.test-box {
  padding: 10px 12px;
  border-radius: var(--radius);
  background: var(--surface-0);
  border: 1px solid var(--line);
  font-size: 13px;
}
.test-box.ok { color: var(--ok-text); }
.test-box.bad { color: var(--bad-text); }
.sample { margin: 6px 0 0; padding-left: 18px; color: var(--text); }

.bk-block { display: grid; gap: 6px; }
.sec-k { font-size: 12px; color: var(--text-2); font-weight: 500; }
.log-box {
  padding: 10px 12px;
  border-radius: var(--r-sm);
  background: var(--bg);
  border: 1px solid var(--line-soft);
  font-size: 12px;
  line-height: 1.68;
  max-height: 160px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.log-box.tall { max-height: 300px; }
.log-box .bad { color: var(--bad-text); }
.log-box .brk { color: var(--warn); }

.layer-list { list-style: none; margin: 0; padding: 0; display: grid; }
.layer-list li {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 0;
  border-top: 1px solid var(--line-soft);
}
.layer-list li:first-child { border-top: 0; padding-top: 0; }
.dot { width: 8px; height: 8px; border-radius: 50%; flex: none; margin-top: 6px; background: var(--text-3); }
.dot.ok { background: var(--ok); }
.dot.warn { background: var(--warn); }
.dot.bad { background: var(--bad); }
.dot.off { background: #363c49; }
.dot.run { background: var(--accent); }
.l-grow { flex: 1; min-width: 0; display: grid; gap: 2px; }
.l-t { font-size: 13.5px; font-weight: 500; }
.l-d { font-size: 12px; color: var(--text-3); overflow-wrap: anywhere; }
.l-d.bad { color: var(--bad-text); }
.l-time { font-size: 11.5px; white-space: nowrap; }
</style>
