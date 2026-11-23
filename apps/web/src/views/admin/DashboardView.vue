<script setup lang="ts">
import type { AdminDashboard, AdminTask } from '@vodhub/shared';
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { api } from '../../api.ts';
import AdminNav from '../../components/AdminNav.vue';

const data = ref<AdminDashboard | null>(null);
const error = ref('');
const toast = ref('');
const busy = ref<string | null>(null);
let pollTimer: ReturnType<typeof setInterval> | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function flash(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ''), 4000);
}

async function refresh() {
  try {
    data.value = await api.admin.dashboard();
    error.value = '';
  } catch (e) {
    error.value = (e as Error).message;
  }
}

onMounted(async () => {
  await refresh();
  // 有任务在跑时刷新得勤一些
  pollTimer = setInterval(() => {
    if (data.value?.tasks.some((t) => t.running) || data.value?.runs.some((r) => r.status === 'running')) void refresh();
  }, 3000);
});
onBeforeUnmount(() => {
  clearInterval(pollTimer);
  clearTimeout(toastTimer);
});

async function run(name: string, label: string) {
  busy.value = name;
  try {
    // 检测类任务等它跑完再刷新；采集可能很久，只触发
    const wait = name !== 'collect';
    const t = await api.admin.runTask(name, wait);
    flash(wait ? (t.lastError ?? t.lastResult ?? `${label}完成`) : `已开始${label}`);
    await refresh();
  } catch (e) {
    flash((e as Error).message);
  } finally {
    busy.value = null;
  }
}

const rate = (x: number | null) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
const ago = (iso: string | null) => {
  if (!iso) return '从未';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  if (min < 1440) return `${Math.round(min / 60)} 小时前`;
  return `${Math.round(min / 1440)} 天前`;
};
const until = (iso: string | null) => {
  if (!iso) return '—';
  const min = Math.round((new Date(iso).getTime() - Date.now()) / 60000);
  return min <= 0 ? '即将' : min < 60 ? `${min} 分钟后` : `${Math.round(min / 60)} 小时后`;
};
const every = (t: AdminTask) => (t.intervalMin >= 1440 ? `每 ${t.intervalMin / 1440} 天` : t.intervalMin >= 60 ? `每 ${t.intervalMin / 60} 小时` : `每 ${t.intervalMin} 分钟`);
const time = (iso: string) => new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const CELL_TEXT = { ok: '全部正常', warn: '部分失败', bad: '大部分失败', none: '无检测' } as const;
const TODO_TAG = { breaker: '熔断', stale: '停更', categories: '分类', degraded: '降级', merge: '合并', task: '任务', backup: '备份' } as const;
const hourLabel = (i: number) => `${24 - i} 小时前`;
</script>

<template>
  <div class="container page">
    <AdminNav />
    <div class="head">
      <div>
        <h1 class="title-serif">仪表盘</h1>
        <p class="faint">
          <template v-if="data">定时任务{{ data.schedulerOn ? '运行中' : '未启动（RUN_SCHEDULER=false），可在下方手动运行' }}</template>
        </p>
      </div>
      <div class="row">
        <button type="button" class="btn" :disabled="busy === 'health-api'" @click="run('health-api', '全部源健康检测')">
          {{ busy === 'health-api' ? '检测中…' : '全部源健康检测' }}
        </button>
        <button type="button" class="btn primary" :disabled="busy === 'collect'" @click="run('collect', '增量采集')">立即增量采集</button>
      </div>
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="toast" class="toast" role="status">{{ toast }}</p>

    <template v-if="data">
      <div class="kpis">
        <div class="kpi card">
          <div class="k">影片总数</div>
          <div class="v mono">{{ data.kpis.videos.toLocaleString() }}</div>
        </div>
        <div class="kpi card">
          <div class="k">今日更新</div>
          <div class="v mono">{{ data.kpis.updatedToday.toLocaleString() }}</div>
        </div>
        <div class="kpi card">
          <div class="k">可用采集源</div>
          <div class="v mono">{{ data.kpis.sourcesUsable }}<span class="of">/{{ data.kpis.sourcesTotal }}</span></div>
          <div v-if="data.kpis.sourcesOpen" class="s bad">{{ data.kpis.sourcesOpen }} 个熔断中</div>
        </div>
        <div class="kpi card">
          <div class="k">24h 播放失败率</div>
          <div class="v mono" :class="{ bad: (data.kpis.playFailRate24h ?? 0) > 0.2 }">{{ rate(data.kpis.playFailRate24h) }}</div>
          <div class="s faint">共 {{ data.kpis.playReports24h }} 次播放上报</div>
        </div>
        <div class="kpi card">
          <div class="k">今日去广告段数</div>
          <div class="v mono ad">{{ data.kpis.adGroupsToday }}</div>
          <div v-if="data.kpis.fingerprintShareToday != null" class="s faint">指纹库命中 {{ rate(data.kpis.fingerprintShareToday) }}</div>
        </div>
      </div>

      <div class="grid">
        <div class="col">
          <section class="card pad s-uptime">
            <div class="sh">
              <h2>24 小时可用性</h2>
              <span class="legend faint">
                <span><i class="cell ok"></i>正常</span><span><i class="cell warn"></i>部分失败</span><span><i class="cell bad"></i>失败</span><span><i class="cell none"></i>无检测</span>
              </span>
            </div>
            <div v-for="u in data.uptime" :key="u.sourceId" class="uptime">
              <RouterLink class="un" :to="`/admin/sources?id=${u.sourceId}`">{{ u.name }}</RouterLink>
              <div class="cells" role="img" :aria-label="`${u.name} 近 24 小时可用率 ${u.pct ?? '无数据'}${u.pct != null ? '%' : ''}`">
                <i v-for="(c, i) in u.cells" :key="i" class="cell" :class="c" :title="`${hourLabel(i)}：${CELL_TEXT[c]}`"></i>
              </div>
              <span class="mono pct">{{ u.pct == null ? '—' : `${u.pct}%` }}</span>
            </div>
            <p v-if="!data.uptime.length" class="faint">还没有启用的采集源。</p>
          </section>

          <section class="card pad s-tasks">
            <div class="sh"><h2>定时任务</h2></div>
            <ul class="tasks">
              <li v-for="t in data.tasks" :key="t.name">
                <div class="tn">
                  <i class="dot" :class="t.running ? 'run' : t.lastError ? 'bad' : t.lastRunAt ? 'ok' : ''" aria-hidden="true"></i>
                  <strong>{{ t.label }}</strong>
                  <span class="faint">{{ every(t) }}</span>
                </div>
                <div class="ti faint">
                  <template v-if="t.running">运行中…</template>
                  <template v-else>
                    上次 {{ ago(t.lastRunAt) }}<template v-if="t.lastResult"> · {{ t.lastResult }}</template>
                    <template v-if="data.schedulerOn"> · 下次 {{ until(t.nextRunAt) }}</template>
                  </template>
                </div>
                <div v-if="t.lastError" class="bad terr">{{ t.lastError }}</div>
                <button type="button" class="btn small ghost" :disabled="t.running || busy === t.name" @click="run(t.name, t.label)">运行</button>
              </li>
            </ul>
          </section>
        </div>
        <div class="col">
          <section class="card pad s-todos">
            <div class="sh">
              <h2>待处理</h2>
              <span v-if="data.todos.length" class="faint more mono">{{ data.todos.length }}</span>
            </div>
            <ul class="todos">
              <li v-for="(t, i) in data.todos" :key="i">
                <RouterLink :to="t.href" class="todo">
                  <span class="badge" :class="t.kind === 'breaker' || t.kind === 'degraded' || t.kind === 'task' ? 'bad' : t.kind === 'merge' ? 'accent' : 'warn'">{{ TODO_TAG[t.kind] }}</span>
                  <span class="tt">
                    <span>{{ t.text }}</span>
                    <span class="faint">{{ t.sub }}</span>
                  </span>
                </RouterLink>
              </li>
              <li v-if="!data.todos.length" class="faint all-clear"><i class="dot ok"></i>没有需要处理的事项</li>
            </ul>
          </section>

          <section class="card pad s-runs">
            <div class="sh">
              <h2>最近采集</h2>
              <RouterLink to="/admin/sources" class="faint more">全部</RouterLink>
            </div>
            <ul class="runs">
              <li v-for="r in data.runs" :key="r.id">
                <span class="mono faint">{{ time(r.startedAt) }}</span>
                <span>{{ r.sourceName }} · {{ r.mode === 'full' ? '全量' : '增量' }}</span>
                <span v-if="r.status === 'running'" class="badge accent">进行中 · 第 {{ r.pages }} 页</span>
                <span v-else-if="r.status === 'ok'" class="faint nums" :title="`新增 ${r.added}，更新 ${r.updated}`">
                  新增 <b class="mono" :class="{ zero: !r.added }">{{ r.added }}</b> · 更新 <b class="mono" :class="{ zero: !r.updated }">{{ r.updated }}</b>
                </span>
                <span v-else class="badge bad" :title="r.error ?? ''">失败</span>
              </li>
              <li v-if="!data.runs.length" class="faint">暂无记录</li>
            </ul>
          </section>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { margin: 0 0 4px; font-size: 28px; }
.head p { margin: 0; font-size: 14px; }
.toast { position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); z-index: 50; margin: 0; padding: 10px 16px; border-radius: 8px; background: var(--surface-2); border: 1px solid var(--line); box-shadow: 0 8px 24px rgb(0 0 0 / 0.4); }
.kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 16px; }
.kpi { padding: 14px 16px; display: grid; gap: 2px; }
.k { font-size: 13px; color: var(--text-2); }
.v { font-size: 28px; font-weight: 600; line-height: 1.3; }
.v .of { font-size: 16px; color: var(--text-3); font-weight: 400; }
.v.ad { color: var(--ad); }
.s { font-size: 12px; }
.bad { color: var(--bad); }
/* 两列各自往下排，左右卡片高度不一样也不会留空 */
.grid { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 16px; align-items: start; }
.col { display: grid; gap: 16px; align-content: start; min-width: 0; }
@media (max-width: 900px) {
  .grid { grid-template-columns: 1fr; }
  /* 窄屏一列时待处理放最前面 */
  .col { display: contents; }
  .s-todos { order: 1; }
  .s-uptime { order: 2; }
  .s-runs { order: 3; }
  .s-tasks { order: 4; }
}
.pad { padding: 16px 18px; }
.sh { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
.sh h2 { margin: 0; font-family: var(--serif); font-size: 18px; }
.more { font-size: 13px; }
.legend { display: flex; gap: 12px; font-size: 12px; flex-wrap: wrap; }
.legend span { display: inline-flex; align-items: center; gap: 4px; }
.uptime { display: grid; grid-template-columns: 90px minmax(0, 1fr) 56px; align-items: center; gap: 10px; padding: 6px 0; font-size: 14px; }
.un { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cells { display: grid; grid-template-columns: repeat(24, 1fr); gap: 2px; }
.cell { display: inline-block; height: 18px; min-width: 6px; border-radius: 2px; background: var(--surface-2); }
.legend .cell { width: 10px; height: 10px; }
.cell.ok { background: var(--ok); }
.cell.warn { background: var(--warn); }
.cell.bad { background: var(--bad); }
.pct { text-align: right; font-size: 13px; }
.todos, .runs, .tasks { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
.todo { display: flex; align-items: flex-start; gap: 10px; padding: 8px 6px; border-radius: 8px; min-height: 44px; }
.todo:hover { background: var(--surface-2); color: var(--text); }
.tt { display: grid; font-size: 14px; }
.tt .faint { font-size: 12px; }
.runs li { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 13px; padding: 6px 0; border-bottom: 1px solid var(--line); }
.runs li:last-child { border-bottom: 0; }
.runs li > span:nth-child(2) { flex: 1; }
.nums { font-size: 12px; }
.nums b { color: var(--text); font-weight: 600; }
.nums b.zero { color: var(--text-3); font-weight: 400; }
.all-clear { display: flex; align-items: center; gap: 8px; padding: 8px 6px; font-size: 14px; }
.dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--text-3); align-self: center; }
.dot.ok { background: var(--ok); }
.dot.bad { background: var(--bad); }
.dot.run { background: var(--accent); animation: pulse 1.2s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: 0.3; } }
.tasks li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 12px; padding: 8px 0; border-bottom: 1px solid var(--line); }
.tasks li:last-child { border-bottom: 0; }
.tn { display: flex; gap: 8px; align-items: baseline; font-size: 14px; }
.tn .faint { font-size: 12px; }
.ti, .terr { grid-column: 1; font-size: 12px; overflow-wrap: anywhere; padding-left: 15px; }
.tasks .btn { grid-column: 2; grid-row: 1 / span 3; align-self: center; }
@media (max-width: 640px) { .uptime { grid-template-columns: 64px minmax(0, 1fr) 48px; } }
</style>
