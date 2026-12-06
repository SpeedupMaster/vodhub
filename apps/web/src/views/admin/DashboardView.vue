<script setup lang="ts">
import type { AdminDashboard, AdminTask } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { api } from '../../api.ts';
import { formatTaskInterval, isUptimeSourceIssue, visibleAdminTasks, visibleAdminTodos } from '../../lib/adminHelpers.ts';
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

onMounted(async () => {
  await refresh();
  let tick = 0;
  pollTimer = setInterval(() => {
    tick++;
    const active = data.value?.tasks.some((t) => t.running) || data.value?.runs.some((r) => r.status === 'running');
    if (active || tick % 10 === 0) void refresh();
  }, 3000);
});
onBeforeUnmount(() => {
  clearInterval(pollTimer);
  clearTimeout(toastTimer);
});

async function run(name: string, label: string) {
  busy.value = name;
  try {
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

async function probe(sourceId: number) {
  busy.value = `probe:${sourceId}`;
  try {
    const r = await api.admin.probeSource(sourceId);
    const play = r.play.length ? ` · 播放 ${r.play.filter((p) => p.ok).length}/${r.play.length}` : '';
    flash(`接口${r.api.ok ? '正常' : '失败'}${play}`);
    await refresh();
  } catch (e) {
    flash((e as Error).message);
  } finally {
    busy.value = null;
  }
}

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
  merge: '去合并',
  task: '',
  backup: '去备份',
};

const todos = computed(() => (data.value ? visibleAdminTodos(data.value.todos) : []));
const tasks = computed(() => (data.value ? visibleAdminTasks(data.value.tasks) : []));
const recentRuns = computed(() => (data.value?.runs ?? []).slice(0, 5));
const taskLabel = (name: string) => tasks.value.find((t) => t.name === name)?.label ?? name;

const rate = (x: number | null) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);

const CELL_TEXT = { ok: '全部正常', warn: '部分失败', bad: '大部分失败', none: '无检测' } as const;
const hourLabel = (i: number) => `${24 - i} 小时前`;
const isIssue = (u: AdminDashboard['uptime'][number]) => isUptimeSourceIssue(u, todos.value);
const uptimeIssues = computed(() =>
  [...(data.value?.uptime ?? [])].filter(isIssue).sort((a, b) => (a.pct ?? -1) - (b.pct ?? -1)),
);
const uptimeRest = computed(() => (data.value?.uptime ?? []).filter((u) => !isIssue(u)));
const restSummary = computed(() => {
  const r = uptimeRest.value;
  if (!r.length) return '';
  const measured = r.filter((u) => u.pct != null);
  const names = r.map((u) => u.name).join('、');
  if (!measured.length) return `${r.length} 个采集源尚无 24h 检测数据：${names}`;
  if (measured.length === r.length) return `${uptimeIssues.value.length ? '其余' : '全部'} ${r.length} 个采集源近 24 小时 100% 正常：${names}`;
  return `${measured.length} 个采集源正常，${r.length - measured.length} 个暂无检测数据`;
});
const sourceTone = (pct: number | null) => (pct == null ? '' : pct >= 95 ? 'ok' : pct >= 80 ? 'warn' : 'bad');
const sourceState = (sourceId: number) => {
  const t = todos.value.find((x) => x.sourceId === sourceId && (x.kind === 'breaker' || x.kind === 'degraded'));
  return t ? (t.kind === 'breaker' ? '熔断' : '降级') : '';
};

const taskTone = (t: AdminTask) => (t.running ? 'run' : t.lastError ? 'bad' : t.lastRunAt ? 'ok' : 'off');
const clock = (iso: string) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return d.toLocaleString('zh-CN', today ? { hour: '2-digit', minute: '2-digit' } : { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};
</script>

<template>
  <div class="a-stack">
    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="toast" class="a-toast" role="status">{{ toast }}</p>
    <p v-if="!data && !error" class="empty">加载中…</p>

    <template v-if="data">
      <!-- 单行运行状态脉冲带 -->
      <section class="status-ribbon" aria-label="站点运行状态">
        <div class="ribbon-metrics">
          <div class="rm">
            <span class="rm-k">影片总数</span>
            <span class="rm-v">{{ data.kpis.videos.toLocaleString() }}</span>
          </div>
          <span class="ribbon-sep" aria-hidden="true"></span>
          <div class="rm">
            <span class="rm-k">今日更新</span>
            <span class="rm-v">{{ data.kpis.updatedToday ? `+${data.kpis.updatedToday.toLocaleString()}` : '0' }}</span>
          </div>
          <span class="ribbon-sep" aria-hidden="true"></span>
          <div class="rm">
            <span class="rm-k">可用采集源</span>
            <span class="rm-v" :class="{ warn: data.kpis.sourcesUsable < data.kpis.sourcesTotal }">
              {{ data.kpis.sourcesUsable }}<small>/{{ data.kpis.sourcesTotal }}</small>
            </span>
          </div>
          <span class="ribbon-sep" aria-hidden="true"></span>
          <div class="rm">
            <span class="rm-k">24h 播放失败率</span>
            <span class="rm-v" :class="{ bad: (data.kpis.playFailRate24h ?? 0) > 0.2, ok: data.kpis.playFailRate24h != null && data.kpis.playFailRate24h <= 0.05 }">
              {{ rate(data.kpis.playFailRate24h) }}
            </span>
          </div>
          <span class="ribbon-sep" aria-hidden="true"></span>
          <div class="rm">
            <span class="rm-k">今日去广告</span>
            <span class="rm-v ad">{{ data.kpis.adGroupsToday }}<small> 段</small></span>
          </div>
        </div>
        <div class="ribbon-actions">
          <button type="button" class="btn" :disabled="busy === 'health-api'" @click="run('health-api', '全部源健康检测')">
            {{ busy === 'health-api' ? '检测中…' : '全部健康检测' }}
          </button>
          <button type="button" class="btn primary" :disabled="busy === 'collect'" @click="run('collect', '增量采集')">
            {{ busy === 'collect' ? '启动中…' : '立即增量采集' }}
          </button>
        </div>
      </section>

      <!-- 待处理事项聚焦卡（无待处理时收拢为安静的一行绿勾） -->
      <section v-if="todos.length" class="cinema-card hot-accent" aria-labelledby="todo-h">
        <div class="card-h">
          <h2 id="todo-h">需要处理 <span class="cnt-pill bad">{{ todos.length }}</span></h2>
          <span class="end hint">处理完自动消失</span>
        </div>
        <ul class="c-list">
          <li v-for="(t, i) in todos" :key="i" class="c-row todo-row">
            <span class="ticon" :class="TODO_TONE[t.kind]" aria-hidden="true">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path :d="TODO_ICON[t.kind]" /></svg>
            </span>
            <div class="c-grow">
              <span class="c-t">{{ t.text }}</span>
              <span class="c-d wrap">{{ t.sub }}</span>
            </div>
            <div class="c-acts">
              <button
                v-if="t.kind === 'breaker' && t.sourceId"
                type="button"
                class="btn small ghost"
                :disabled="busy === `probe:${t.sourceId}`"
                @click="probe(t.sourceId)"
              >
                {{ busy === `probe:${t.sourceId}` ? '探测中…' : '立即探测' }}
              </button>
              <button
                v-if="t.kind === 'task' && t.task"
                type="button"
                class="btn small"
                :disabled="busy === t.task"
                @click="run(t.task, taskLabel(t.task))"
              >
                {{ busy === t.task ? '运行中…' : '重试' }}
              </button>
              <RouterLink
                v-if="TODO_CTA[t.kind]"
                :to="t.kind === 'categories' && t.sourceId ? `/admin/sources?id=${t.sourceId}&cat=1` : t.href"
                class="btn small"
              >
                {{ TODO_CTA[t.kind] }}
              </RouterLink>
            </div>
          </li>
        </ul>
      </section>
      <div v-else class="all-clear" role="status">
        <span class="ticon ok" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-10" /></svg>
        </span>
        <span>各项运行正常，当前没有需要处理的事项</span>
      </div>

      <!-- 等高双卡：左（异常源速览 + 最近 5 条采集），右（后台定时任务唯一归口） -->
      <div class="dual-grid">
        <section class="cinema-card" aria-labelledby="src-quick-h">
          <div class="card-h">
            <h2 id="src-quick-h">采集源健康与近期采集</h2>
            <RouterLink to="/admin/sources" class="end more">全部采集源 →</RouterLink>
          </div>
          <ul class="c-list">
            <li v-for="u in uptimeIssues" :key="u.sourceId" class="c-row src-issue">
              <RouterLink :to="`/admin/sources?id=${u.sourceId}`" class="u-name">
                <span class="dot" :class="sourceTone(u.pct) || 'bad'" aria-hidden="true"></span>
                <span class="nm">{{ u.name }}</span>
                <span v-if="sourceState(u.sourceId)" class="badge bad">{{ sourceState(u.sourceId) }}</span>
              </RouterLink>
              <div class="mini-ticks" role="img" :aria-label="`${u.name} 近 24 小时可用率 ${u.pct ?? '无数据'}${u.pct != null ? '%' : ''}`">
                <i v-for="(c, idx) in u.cells" :key="idx" :class="c" :title="`${hourLabel(idx)}：${CELL_TEXT[c]}`"></i>
              </div>
              <span class="mono pct" :class="sourceTone(u.pct)">{{ u.pct == null ? '—' : `${u.pct}%` }}</span>
            </li>
            <li v-for="r in recentRuns" :key="r.id" class="c-row run-row">
              <span class="mono faint rt">{{ clock(r.startedAt) }}</span>
              <span class="dot" :class="r.status === 'running' ? 'run' : r.status === 'ok' ? 'ok' : 'bad'" aria-hidden="true"></span>
              <div class="c-grow">
                <span class="c-t">{{ r.sourceName }} <span class="faint">· {{ r.mode === 'full' ? '全量' : '增量' }}</span></span>
              </div>
              <span v-if="r.status === 'running'" class="badge accent">第 {{ r.pages }} 页</span>
              <span v-else-if="r.status === 'ok'" class="nums">
                新增 <b class="mono" :class="{ zero: !r.added }">{{ r.added }}</b> · 更新 <b class="mono" :class="{ zero: !r.updated }">{{ r.updated }}</b>
              </span>
              <span v-else class="badge bad" :title="r.error ?? ''">失败</span>
            </li>
            <li v-if="!uptimeIssues.length && !recentRuns.length" class="c-row faint">暂无采集记录</li>
          </ul>
          <div v-if="restSummary" class="rest-line">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--ok)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10" /></svg>
            <span>{{ restSummary }}</span>
          </div>
        </section>

        <section id="sec-tasks" class="cinema-card" aria-labelledby="task-h">
          <div class="card-h">
            <h2 id="task-h">后台任务 <span class="cnt-pill">{{ tasks.length }}</span></h2>
            <span class="end hint">{{ data.schedulerOn ? '自动定时运行' : '定时未启用' }}</span>
          </div>
          <ul class="c-list">
            <li v-for="t in tasks" :key="t.name" class="c-row">
              <span class="dot" :class="taskTone(t)" aria-hidden="true"></span>
              <div class="c-grow">
                <span class="c-t">{{ t.label }}</span>
                <span class="c-d wrap" :class="{ bad: t.lastError && !t.running }">
                  {{ formatTaskInterval(t.intervalMin) }} ·
                  {{ t.running ? '运行中…' : t.lastError ? `失败：${t.lastError}` : (t.lastResult ?? `上次 ${ago(t.lastRunAt)}`) }}
                </span>
              </div>
              <span class="task-next mono faint">{{ t.running ? '运行中' : data.schedulerOn ? until(t.nextRunAt) : '手动' }}</span>
              <button
                type="button"
                class="btn small ghost play-btn"
                :disabled="t.running || busy === t.name"
                :aria-label="`运行${t.label}`"
                :title="`立即运行${t.label}`"
                @click="run(t.name, t.label)"
              >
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
.ticon {
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  background: var(--surface-2);
  color: var(--text-2);
}
.ticon.bad { background: var(--tint-bad); color: var(--bad-text); }
.ticon.warn { background: var(--tint-warn); color: var(--warn); }
.ticon.accent { background: var(--accent-soft); color: var(--accent-text); }
.ticon.ok { background: var(--tint-ok); color: var(--ok); }

.all-clear {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 16px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line-soft);
  font-size: 13.5px;
  color: var(--text-2);
}
.todo-row { flex-wrap: wrap; }

.dual-grid {
  display: grid;
  grid-template-columns: 1.25fr 1fr;
  gap: 18px;
  align-items: start;
}
@media (max-width: 960px) {
  .dual-grid { grid-template-columns: 1fr; }
}

.src-issue { flex-wrap: wrap; }
.u-name {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 130px;
  color: var(--text);
}
.u-name:hover { color: var(--accent-text); }
.u-name .nm { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pct { width: 42px; text-align: right; font-size: 13px; }
.pct.ok { color: var(--ok-text); }
.pct.warn { color: var(--warn); }
.pct.bad { color: var(--bad-text); }

.rt { flex: none; min-width: 44px; font-size: 12px; }
.nums { font-size: 12.5px; color: var(--text-3); white-space: nowrap; }
.nums b { color: var(--text); font-weight: 600; }
.nums b.zero { color: var(--text-3); font-weight: 400; }

.rest-line {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 11px 20px 13px;
  border-top: 1px dashed var(--line);
  font-size: 12.5px;
  color: var(--text-2);
}
.task-next { font-size: 12px; white-space: nowrap; }
.play-btn { width: 32px; padding: 0; flex: none; }

@media (max-width: 640px) {
  .todo-row .c-acts { width: 100%; justify-content: flex-end; }
  .rest-line { padding: 10px 16px 12px; }
}
</style>
