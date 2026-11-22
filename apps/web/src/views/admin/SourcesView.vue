<script setup lang="ts">
import type { Category, CollectRun, SourceCategory, SourceSummary, SourceTestResult } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { api, type SourceInput } from '../../api.ts';
import AdminNav from '../../components/AdminNav.vue';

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
const emptyForm = (): SourceInput & { id: number | null; headersText: string } => ({
  id: null,
  name: '',
  apiUrl: '',
  format: 'json',
  enabled: true,
  weight: 50,
  requestIntervalMs: 500,
  headers: {},
  adFilter: true,
  headersText: '',
});
const form = reactive(emptyForm());
const formOpen = ref(false);
const formError = ref('');
const saving = ref(false);

function openForm(s?: SourceSummary) {
  Object.assign(form, emptyForm());
  formError.value = '';
  if (s) {
    Object.assign(form, { ...s, headersText: Object.entries(s.headers).map(([k, v]) => `${k}: ${v}`).join('\n') });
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

// ---------- 分类绑定 ----------
const catSource = ref<number | null>(null);
const catRows = ref<SourceCategory[]>([]);
const catSaving = ref(false);
const catName = computed(() => sources.value.find((s) => s.id === catSource.value)?.name ?? '');

async function openCategories(id: number) {
  catSource.value = id;
  catRows.value = await api.admin.categories(id);
}

async function reloadRemoteCategories() {
  if (!catSource.value) return;
  try {
    await api.admin.refreshCategories(catSource.value);
    catRows.value = await api.admin.categories(catSource.value);
  } catch (e) {
    flash((e as Error).message);
  }
}

async function saveCategories() {
  if (!catSource.value) return;
  catSaving.value = true;
  try {
    await api.admin.saveCategories(
      catSource.value,
      catRows.value.map((r) => ({ remoteTypeId: r.remoteTypeId, categoryId: r.categoryId })),
    );
    flash('分类绑定已保存，下次采集生效');
    catSource.value = null;
    await refresh();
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
        <h1 class="title-serif">采集源</h1>
        <p class="faint">兼容苹果 CMS v10 接口（…/api.php/provide/vod）。只采集 m3u8 线路；同名同年份的影片会自动合并。</p>
      </div>
      <button type="button" class="btn primary" @click="openForm()">添加采集源</button>
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="toast" class="toast" role="status">{{ toast }}</p>

    <div v-if="!sources.length && !error" class="card empty">
      <p>还没有采集源。</p>
      <p class="faint">本地演示可以先运行 <code>pnpm mock:cms</code>，然后添加 http://127.0.0.1:8790/a/api.php/provide/vod</p>
    </div>

    <div v-else class="list">
      <article v-for="s in sources" :key="s.id" class="src card" :class="{ off: !s.enabled }">
        <div class="src-main">
          <div class="row title-row">
            <strong class="name">{{ s.name }}</strong>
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
          <button type="button" class="btn small" :disabled="testing === s.id" @click="test(s)">{{ testing === s.id ? '测试中…' : '测试' }}</button>
          <button type="button" class="btn small" @click="openCategories(s.id)">分类绑定</button>
          <button type="button" class="btn small" :disabled="s.running" @click="collect(s, 'incremental')">增量采集</button>
          <button type="button" class="btn small" :disabled="s.running" @click="collect(s, 'full')">全量采集</button>
          <button type="button" class="btn small ghost" @click="openForm(s)">编辑</button>
          <button type="button" class="btn small ghost" @click="toggle(s)">{{ s.enabled ? '停用' : '启用' }}</button>
          <button type="button" class="btn small ghost danger" @click="remove(s)">删除</button>
        </div>
      </article>
    </div>

    <section>
      <div class="section-head">
        <h2>采集日志</h2>
        <button type="button" class="btn small ghost" @click="refresh">刷新</button>
      </div>
      <div class="card table-wrap">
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

    <!-- 新增 / 编辑 -->
    <div v-if="formOpen" class="modal" @click.self="formOpen = false">
      <form class="dialog card" aria-labelledby="form-title" @submit.prevent="submitForm">
        <h2 id="form-title" class="title-serif">{{ form.id ? '编辑采集源' : '添加采集源' }}</h2>
        <label class="field">名称<input v-model="form.name" class="input" required maxlength="40" /></label>
        <label class="field">
          接口地址
          <input v-model="form.apiUrl" class="input mono" required type="url" placeholder="https://example.com/api.php/provide/vod" />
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
    <div v-if="catSource" class="modal" @click.self="catSource = null">
      <div class="dialog card wide" role="dialog" aria-labelledby="cat-title">
        <div class="row between">
          <h2 id="cat-title" class="title-serif">{{ catName }} · 分类绑定</h2>
          <button type="button" class="btn small ghost" @click="reloadRemoteCategories">重新拉取分类</button>
        </div>
        <p class="faint">只有绑定了本站分类的源分类才会被采集。已按名称自动猜测，伦理、福利类默认不采集。</p>
        <div class="cat-list">
          <label v-for="r in catRows" :key="r.remoteTypeId" class="cat-row">
            <span :class="{ child: r.remoteParentId }">{{ r.remoteName }} <span class="faint mono">#{{ r.remoteTypeId }}</span></span>
            <select v-model="r.categoryId" class="input">
              <option :value="null">不采集</option>
              <option v-for="c in siteCategories" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
          </label>
          <p v-if="!catRows.length" class="faint">还没有拉取到分类，点击右上角“重新拉取分类”。</p>
        </div>
        <div class="row end">
          <button type="button" class="btn ghost" @click="catSource = null">取消</button>
          <button type="button" class="btn primary" :disabled="catSaving" @click="saveCategories">保存</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { margin: 0 0 4px; font-size: 28px; }
.head p { margin: 0; font-size: 14px; }
code { font-family: var(--mono); color: var(--accent); }
.toast { position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); z-index: 50; margin: 0; padding: 10px 16px; border-radius: 8px; background: var(--surface-2); border: 1px solid var(--line); box-shadow: 0 8px 24px rgb(0 0 0 / 0.4); }
.list { display: grid; gap: 12px; }
.src { display: flex; justify-content: space-between; gap: 20px; padding: 16px 18px; flex-wrap: wrap; }
.src.off { opacity: 0.6; }
.src-main { display: grid; gap: 6px; min-width: 0; flex: 1 1 380px; }
.title-row { gap: 8px; }
.name { font-size: 17px; }
.url { font-size: 12px; overflow-wrap: anywhere; }
.stats { gap: 18px; font-size: 13px; color: var(--text-2); }
.stats .warn { color: var(--warn); }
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
.cat-list { display: grid; gap: 6px; }
.cat-row { display: grid; grid-template-columns: 1fr 160px; align-items: center; gap: 12px; font-size: 14px; }
.cat-row .child { padding-left: 16px; }
</style>
