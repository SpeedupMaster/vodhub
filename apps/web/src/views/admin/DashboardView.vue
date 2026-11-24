<script setup lang="ts">
import type { AdminDashboard, AdminTask } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { api } from '../../api.ts';
import { adminStatus as data, adminStatusError as error, ago, refreshAdminStatus as refresh, until } from '../../lib/adminStatus.ts';

const toast = ref('');
const busy = ref<string | null>(null);
let pollTimer: ReturnType<typeof setInterval> | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function flash(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ''), 4000);
}

const updatedAt = ref<Date | null>(null);
async function reload() {
  await refresh();
  updatedAt.value = new Date();
}

onMounted(async () => {
  await reload();
  // 有任务在跑时 3 秒刷新一次，平时 30 秒
  let tick = 0;
  pollTimer = setInterval(() => {
    tick++;
    const active = data.value?.tasks.some((t) => t.running) || data.value?.runs.some((r) => r.status === 'running');
    if (active || tick % 10 === 0) void reload();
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
    await reload();
  } catch (e) {
    flash((e as Error).message);
  } finally {
    busy.value = null;
  }
}

async function probe(sourceId: number) {
  busy.value = `probe:${sourceId}`;
  try {
    const r = await api.admin.probeSource(sourceId);
    const play = r.play.length ? ` · 播放 ${r.play.filter((p) => p.ok).length}/${r.play.length}` : '';
    flash(`接口${r.api.ok ? '正常' : '失败'}${play}`);
    await reload();
  } catch (e) {
    flash((e as Error).message);
  } finally {
    busy.value = null;
  }
}

// ---------- 需要处理 ----------
type Todo = AdminDashboard['todos'][number];
const TODO_TONE: Record<Todo['kind'], 'bad' | 'warn' | 'accent'> = {
  breaker: 'bad',
  degraded: 'bad',
  task: 'bad',
  stale: 'warn',
  categories: 'warn',
  backup: 'warn',
  merge: 'accent',
};
const TODO_ICON: Record<Todo['kind'], string> = {
  breaker: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9 9l6 6M15 9l-6 6',
  degraded: 'M3 17l6-6 4 4 8-8M15 7h6v6',
  task: 'M12 8v5M12 16.5h.01M10.3 4l-7.6 13.2A2 2 0 0 0 4.4 20h15.2a2 2 0 0 0 1.7-2.8L13.7 4a2 2 0 0 0-3.4 0z',
  stale: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  categories: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  backup: 'M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 7v10c0 1.7 3.6 3 8 3s8-1.3 8-3V7M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  merge: 'M7 4v6a5 5 0 0 0 5 5h5M14 12l3 3-3 3M7 20v-4',
};
const TODO_CTA: Record<Todo['kind'], string> = {
  breaker: '查看源',
  degraded: '查看源',
  stale: '查看源',
  categories: '绑定分类',
  merge: '去处理',
  task: '查看任务',
  backup: '去备份',
};
const taskLabel = (name: string) => data.value?.tasks.find((t) => t.name === name)?.label ?? name;

// ---------- 指标 ----------
const rate = (x: number | null) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);

// ---------- 24 小时可用性：只露出有问题的源，其余折叠成一句话 ----------
const CELL_TEXT = { ok: '全部正常', warn: '部分失败', bad: '大部分失败', none: '无检测' } as const;
const hourLabel = (i: number) => `${24 - i} 小时前`;
const uptimeOpen = ref(false);
const uptimeRank = (pct: number | null) => (pct == null ? 100 : pct >= 100 ? 101 : pct);
const uptimeSorted = computed(() => [...(data.value?.uptime ?? [])].sort((a, b) => uptimeRank(a.pct) - uptimeRank(b.pct)));
const isIssue = (u: AdminDashboard['uptime'][number]) => u.pct != null && u.pct < 100;
const uptimeIssues = computed(() => uptimeSorted.value.filter(isIssue));
const uptimeRest = computed(() => uptimeSorted.value.filter((u) => !isIssue(u)));
const uptimeShown = computed(() => (uptimeOpen.value ? uptimeSorted.value : uptimeIssues.value));
const restSummary = computed(() => {
  const r = uptimeRest.value;
  const measured = r.filter((u) => u.pct != null);
  const names = r.map((u) => u.name).join('、');
  if (!measured.length) return `${r.length} 个源还没有检测数据：${names}`;
  if (measured.length === r.length) return `${uptimeIssues.value.length ? '其余' : '全部'} ${r.length} 个源 24 小时全部正常：${names}`;
  return `${measured.length} 个源全部正常，${r.length - measured.length} 个没有检测数据：${names}`;
});
const sourceTone = (pct: number | null) => (pct == null ? '' : pct >= 95 ? 'ok' : pct >= 80 ? 'warn' : 'bad');
const sourceState = (sourceId: number) => {
  const t = data.value?.todos.find((x) => x.sourceId === sourceId && (x.kind === 'breaker' || x.kind === 'degraded'));
  return t ? (t.kind === 'breaker' ? '熔断中' : '降级') : '';
};

// ---------- 任务与采集 ----------
const every = (t: AdminTask) => (t.intervalMin >= 1440 ? `每 ${t.intervalMin / 1440} 天` : t.intervalMin >= 60 ? `每 ${t.intervalMin / 60} 小时` : `每 ${t.intervalMin} 分钟`);
const taskTone = (t: AdminTask) => (t.running ? 'run' : t.lastError ? 'bad' : t.lastRunAt ? 'ok' : 'off');
const clock = (iso: string) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return d.toLocaleString('zh-CN', today ? { hour: '2-digit', minute: '2-digit' } : { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const stamp = computed(() => (updatedAt.value ? updatedAt.value.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : ''));
</script>

<template>
  <div class="a-page">
    <div class="a-head">
      <div>
        <h1>仪表盘</h1>
        <p class="a-sub">
          <template v-if="data && !data.schedulerOn">定时任务未启动（RUN_SCHEDULER=false），可在下方手动运行 · </template>
          <template v-if="stamp">数据截至 {{ stamp }} · 自动刷新</template>
        </p>
      </div>
      <div class="a-actions">
        <button type="button" class="btn" :disabled="busy === 'health-api'" @click="run('health-api', '全部源健康检测')">
          {{ busy === 'health-api' ? '检测中…' : '全部源健康检测' }}
        </button>
        <button type="button" class="btn primary" :disabled="busy === 'collect'" @click="run('collect', '增量采集')">立即增量采集</button>
      </div>
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="toast" class="a-toast" role="status">{{ toast }}</p>
    <p v-if="!data && !error" class="empty">加载中…</p>

    <template v-if="data">
      <section class="panel todo-panel" aria-labelledby="todo-h">
        <div class="panel-h">
          <h2 id="todo-h">需要处理 <span v-if="data.todos.length" class="count">{{ data.todos.length }}</span></h2>
          <span class="end hint">处理完的事项会自动消失</span>
        </div>
        <ul class="lrows todos">
          <li v-for="(t, i) in data.todos" :key="i" class="lrow todo">
            <span class="ticon" :class="TODO_TONE[t.kind]" aria-hidden="true">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path :d="TODO_ICON[t.kind]" /></svg>
            </span>
            <span class="grow">
              <span class="t">{{ t.text }}</span>
              <span class="d">{{ t.sub }}</span>
            </span>
            <span class="tacts">
              <button
                v-if="t.kind === 'breaker' && t.sourceId"
                type="button"
                class="btn small ghost"
                :disabled="busy === `probe:${t.sourceId}`"
                @click="probe(t.sourceId)"
              >
                {{ busy === `probe:${t.sourceId}` ? '探测中…' : '立即探测' }}
              </button>
              <button v-if="t.kind === 'task' && t.task" type="button" class="btn small ghost" :disabled="busy === t.task" @click="run(t.task, taskLabel(t.task))">
                {{ busy === t.task ? '运行中…' : '重试' }}
              </button>
              <RouterLink :to="t.kind === 'categories' && t.sourceId ? `/admin/sources?id=${t.sourceId}&cat=1` : t.href" class="btn small">{{ TODO_CTA[t.kind] }}</RouterLink>
            </span>
          </li>
          <li v-if="!data.todos.length" class="lrow all-clear">
            <span class="ticon ok" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-10" /></svg></span>
            没有需要处理的事项
          </li>
        </ul>
      </section>

      <section class="stat-strip" aria-label="关键指标">
        <div class="stat">
          <span class="k">影片总数</span>
          <span class="v">{{ data.kpis.videos.toLocaleString() }}</span>
          <span class="s">已合并多源重复</span>
        </div>
        <div class="stat">
          <span class="k">今日更新</span>
          <span class="v">{{ data.kpis.updatedToday.toLocaleString() }}</span>
          <span class="s">新增与新集合计</span>
        </div>
        <div class="stat">
          <span class="k">可用采集源</span>
          <span class="v" :class="{ warn: data.kpis.sourcesUsable < data.kpis.sourcesTotal }">{{ data.kpis.sourcesUsable }}<small>/{{ data.kpis.sourcesTotal }}</small></span>
          <span class="s">{{ data.kpis.sourcesOpen ? `${data.kpis.sourcesOpen} 个熔断中` : '没有熔断' }}</span>
        </div>
        <div class="stat">
          <span class="k">24h 播放失败率</span>
          <span class="v" :class="{ bad: (data.kpis.playFailRate24h ?? 0) > 0.2 }">{{ rate(data.kpis.playFailRate24h) }}</span>
          <span class="s">共 {{ data.kpis.playReports24h }} 次播放上报</span>
        </div>
        <div class="stat">
          <span class="k">今日去广告</span>
          <span class="v ad">{{ data.kpis.adGroupsToday }}<small> 段</small></span>
          <span class="s">{{ data.kpis.fingerprintShareToday != null ? `指纹库命中 ${rate(data.kpis.fingerprintShareToday)}` : '今天还没有移除' }}</span>
        </div>
      </section>

      <div class="cols">
        <div class="col-main">
          <section class="panel" aria-labelledby="up-h">
            <div class="panel-h">
              <h2 id="up-h">采集源 · 近 24 小时</h2>
              <span class="legend">
                <span><i class="cell ok"></i>正常</span><span><i class="cell warn"></i>部分失败</span><span><i class="cell bad"></i>失败</span><span><i class="cell none"></i>无检测</span>
              </span>
              <RouterLink to="/admin/sources" class="end more">全部采集源 →</RouterLink>
            </div>
            <div class="panel-b uptime-b">
              <p v-if="!data.uptime.length" class="faint none">还没有启用的采集源。</p>
              <div v-for="u in uptimeShown" :key="u.sourceId" class="uptime">
                <RouterLink class="un" :to="`/admin/sources?id=${u.sourceId}`">
                  <span class="nm">{{ u.name }}</span>
                  <span v-if="sourceState(u.sourceId)" class="ust" :class="sourceTone(u.pct)">{{ sourceState(u.sourceId) }}</span>
                </RouterLink>
                <div class="cells" role="img" :aria-label="`${u.name} 近 24 小时可用率 ${u.pct ?? '无数据'}${u.pct != null ? '%' : ''}`">
                  <i v-for="(c, i) in u.cells" :key="i" class="cell" :class="c" :title="`${hourLabel(i)}：${CELL_TEXT[c]}`"></i>
                </div>
                <span class="mono pct" :class="sourceTone(u.pct)">{{ u.pct == null ? '—' : `${u.pct}%` }}</span>
              </div>
              <div v-if="uptimeRest.length" class="rest">
                <svg v-if="!uptimeOpen" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--ok)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10" /></svg>
                <span class="rest-t">{{ uptimeOpen ? `显示全部 ${uptimeSorted.length} 个源` : restSummary }}</span>
                <button type="button" class="linkbtn" :aria-expanded="uptimeOpen" @click="uptimeOpen = !uptimeOpen">{{ uptimeOpen ? '只看有问题的' : '展开' }}</button>
              </div>
            </div>
          </section>

          <section class="panel" aria-labelledby="runs-h">
            <div class="panel-h">
              <h2 id="runs-h">最近采集</h2>
              <RouterLink to="/admin/sources" class="end more">采集日志 →</RouterLink>
            </div>
            <ul class="lrows panel-b runs">
              <li v-for="r in data.runs" :key="r.id" class="lrow run">
                <span class="mono faint rt">{{ clock(r.startedAt) }}</span>
                <i class="dot" :class="r.status === 'running' ? 'run' : r.status === 'ok' ? 'ok' : 'bad'"></i>
                <span class="grow"><span class="t">{{ r.sourceName }} <span class="faint">· {{ r.mode === 'full' ? '全量' : '增量' }}</span></span></span>
                <span v-if="r.status === 'running'" class="badge accent">进行中 · 第 {{ r.pages }} 页</span>
                <span v-else-if="r.status === 'ok'" class="nums" :title="`新增 ${r.added}，更新 ${r.updated}`">
                  新增 <b class="mono" :class="{ zero: !r.added }">{{ r.added }}</b> · 更新 <b class="mono" :class="{ zero: !r.updated }">{{ r.updated }}</b>
                </span>
                <span v-else class="badge bad" :title="r.error ?? ''">失败</span>
              </li>
              <li v-if="!data.runs.length" class="lrow faint">暂无记录</li>
            </ul>
          </section>
        </div>

        <section class="panel col-side" aria-labelledby="task-h">
          <div class="panel-h">
            <h2 id="task-h">后台任务</h2>
            <RouterLink to="/admin/system" class="end more">系统与备份 →</RouterLink>
          </div>
          <ul class="lrows panel-b">
            <li v-for="t in data.tasks" :key="t.name" class="lrow task">
              <i class="dot" :class="taskTone(t)"></i>
              <span class="grow">
                <span class="t">{{ t.label }}</span>
                <span class="d" :class="{ bad: t.lastError && !t.running }" :title="t.lastError ?? t.lastResult ?? undefined">
                  {{ every(t) }} · {{ t.running ? '运行中…' : t.lastError ? `失败：${t.lastError}` : (t.lastResult ?? `上次 ${ago(t.lastRunAt)}`) }}
                </span>
              </span>
              <span class="next faint" :title="`上次运行 ${ago(t.lastRunAt)}`">{{ t.running ? '运行中' : data.schedulerOn ? until(t.nextRunAt) : '未定时' }}</span>
              <button type="button" class="btn small ghost play" :disabled="t.running || busy === t.name" :aria-label="`运行${t.label}`" :title="`运行${t.label}`" @click="run(t.name, t.label)">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4l13 8-13 8z" /></svg>
              </button>
            </li>
          </ul>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.todo-panel .panel-h .end { margin-left: auto; }
.todos { padding: 0 18px; }
.todo { padding: 12px 0; flex-wrap: wrap; }
.todo .grow { flex: 1 1 280px; }
.ticon { flex: none; width: 30px; height: 30px; border-radius: 8px; display: grid; place-items: center; background: var(--surface-2); color: var(--text-2); }
.ticon.bad { background: var(--tint-bad); color: var(--bad); }
.ticon.warn { background: var(--tint-warn); color: var(--warn); }
.ticon.accent { background: #2e2614; color: var(--accent); }
.ticon.ok { background: var(--tint-ok); color: var(--ok); }
.tacts { display: flex; gap: 8px; margin-left: auto; }
.all-clear { padding: 14px 0; color: var(--text-2); }

.legend { display: flex; gap: 12px; font-size: 12px; color: var(--text-2); flex-wrap: wrap; }
.legend span { display: inline-flex; align-items: center; gap: 5px; }
.legend .cell { width: 9px; height: 9px; min-width: 0; }
.uptime-b { display: grid; gap: 8px; }
.uptime { display: grid; grid-template-columns: 116px minmax(0, 1fr) 58px; align-items: center; gap: 12px; }
.un { display: grid; line-height: 1.3; min-width: 0; color: var(--text); }
.un .nm { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ust { font-size: 11px; color: var(--text-3); }
.cells { display: grid; grid-template-columns: repeat(24, 1fr); gap: 3px; }
.cell { display: inline-block; height: 22px; min-width: 5px; border-radius: 4px; background: var(--surface-2); transition: transform var(--t-fast) var(--ease), filter var(--t-fast) var(--ease); }
.cells .cell:hover { transform: scaleY(1.12); filter: brightness(1.15); }
.cell.ok { background: var(--ok); }
.cell.warn { background: var(--warn); }
.cell.bad { background: #c55346; }
.pct { text-align: right; font-size: 13px; }
.ok { color: var(--ok); }
.warn { color: var(--warn); }
.bad { color: var(--bad); }
.rest { display: flex; align-items: center; gap: 8px; margin-top: 4px; padding-top: 10px; border-top: 1px dashed var(--line); font-size: 13px; color: var(--text-2); }
.rest-t { flex: 1; min-width: 0; }
.none { margin: 0; }
.linkbtn { flex: none; min-height: 32px; padding: 0 6px; border: 0; background: none; color: var(--accent); font: inherit; font-size: 13px; cursor: pointer; }
.linkbtn:hover { text-decoration: underline; }

.runs { padding-top: 4px; }
.run { gap: 12px; }
.rt { flex: 0 0 auto; min-width: 44px; font-size: 12px; }
.nums { font-size: 12px; color: var(--text-3); white-space: nowrap; }
.nums b { color: var(--text); font-weight: 600; }
.nums b.zero { color: var(--text-3); font-weight: 400; }

.col-side.panel { display: block; }
.task .next { font-size: 12px; white-space: nowrap; }
.play { width: 32px; padding: 0; flex: none; }

@media (max-width: 640px) {
  .uptime { grid-template-columns: 72px minmax(0, 1fr) 48px; gap: 8px; }
  .cells { gap: 2px; }
  .tacts { width: 100%; justify-content: flex-end; }
}
</style>
