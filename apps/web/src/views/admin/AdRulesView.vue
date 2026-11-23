<script setup lang="ts">
import type { AdDebugResult, AdFingerprintItem, AdFingerprintList, AdGroupReport, AdRuleItem, AdRulesOverview, FingerprintStatus, SourceSummary } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { ago } from '../../lib/time.ts';
import { api, type AdRuleInput } from '../../api.ts';
import AdminNav from '../../components/AdminNav.vue';
import SectionLayout, { type SectionItem } from '../../components/SectionLayout.vue';

const overview = ref<AdRulesOverview | null>(null);
const sources = ref<SourceSummary[]>([]);
const error = ref('');
const toast = ref('');
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function flash(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ''), 3500);
}

async function refresh() {
  try {
    overview.value = await api.admin.ads();
    error.value = '';
  } catch (e) {
    error.value = (e as Error).message;
  }
}

onMounted(async () => {
  sources.value = await api.admin.sources().catch(() => []);
  await refresh();
  if (overview.value) dbg.threshold = overview.value.settings.threshold;
  await loadFp();
});
onBeforeUnmount(() => clearTimeout(toastTimer));

const fmt = (sec: number) => {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
};

// ---------- 全局设置 ----------
const settingsForm = reactive({ enabled: true, threshold: 60, ratioPct: 10, fingerprint: true, fingerprintMinVideos: 5 });
const settingsOpen = ref(false);
function openSettings() {
  const s = overview.value!.settings;
  Object.assign(settingsForm, {
    enabled: s.enabled,
    threshold: s.threshold,
    ratioPct: Math.round(s.maxRemoveRatio * 100),
    fingerprint: s.fingerprint,
    fingerprintMinVideos: s.fingerprintMinVideos,
  });
  settingsOpen.value = true;
}
async function saveSettings() {
  try {
    await api.admin.saveAdSettings({
      enabled: settingsForm.enabled,
      threshold: Number(settingsForm.threshold),
      maxRemoveRatio: Number(settingsForm.ratioPct) / 100,
      fingerprint: settingsForm.fingerprint,
      fingerprintMinVideos: Number(settingsForm.fingerprintMinVideos),
    });
    settingsOpen.value = false;
    flash('设置已保存，新的播放请求立即生效');
    await Promise.all([refresh(), loadFp()]);
  } catch (e) {
    flash((e as Error).message);
  }
}
async function toggleGlobal() {
  await api.admin.saveAdSettings({ enabled: !overview.value!.settings.enabled });
  await refresh();
}

// ---------- 自定义规则 ----------
const kindLabel: Record<AdRuleItem['kind'], string> = { host: '域名', path: '路径包含', regex: '正则' };
const kindHint: Record<AdRuleItem['kind'], string> = {
  host: '例如 ads.example.com，子域名也算命中',
  path: '分片地址里包含这段文字就算命中，例如 /adjump/',
  regex: '对完整分片地址做正则匹配，例如 /ad_\\d+\\.ts$',
};
const emptyRule = (): AdRuleInput & { id: number | null } => ({ id: null, name: '', kind: 'path', pattern: '', points: 100, sourceId: null, enabled: true });
const ruleForm = reactive(emptyRule());
const ruleOpen = ref(false);
const ruleError = ref('');
function openRule(r?: AdRuleItem) {
  Object.assign(ruleForm, emptyRule(), r ? { id: r.id, name: r.name, kind: r.kind, pattern: r.pattern, points: r.points, sourceId: r.sourceId, enabled: r.enabled } : {});
  ruleError.value = '';
  ruleOpen.value = true;
}
async function saveRule() {
  ruleError.value = '';
  const { id, ...body } = ruleForm;
  body.points = Number(body.points);
  try {
    if (id) await api.admin.updateAdRule(id, body);
    else await api.admin.createAdRule(body);
    ruleOpen.value = false;
    flash('规则已保存');
    await refresh();
  } catch (e) {
    ruleError.value = (e as Error).message;
  }
}
async function toggleRule(r: AdRuleItem) {
  await api.admin.updateAdRule(r.id, { enabled: !r.enabled });
  await refresh();
}
async function removeRule(r: AdRuleItem) {
  if (!confirm(`删除规则「${r.name}」？`)) return;
  await api.admin.deleteAdRule(r.id);
  await refresh();
}

// ---------- 调试器 ----------
const dbg = reactive({ input: '', sourceId: null as number | null, threshold: 60 });
const result = ref<AdDebugResult | null>(null);
const analyzing = ref(false);
const dbgError = ref('');
const view = ref<'seg' | 'raw'>('seg');

async function analyze() {
  const raw = dbg.input.trim();
  if (!raw) return;
  analyzing.value = true;
  dbgError.value = '';
  try {
    const target = /^\d+$/.test(raw) ? { episodeId: Number(raw) } : { url: raw };
    result.value = await api.admin.debugAds({ ...target, sourceId: dbg.sourceId, threshold: dbg.threshold });
  } catch (e) {
    dbgError.value = (e as Error).message;
    result.value = null;
  } finally {
    analyzing.value = false;
  }
}
function step(delta: number) {
  dbg.threshold = Math.min(200, Math.max(10, dbg.threshold + delta));
  if (result.value) void analyze();
}

type Verdict = 'removed' | 'partial' | 'edge' | 'kept';
const verdictOf = (g: AdGroupReport): Verdict =>
  g.removed.length === g.count ? 'removed' : g.removed.length > 0 ? 'partial' : g.edge && g.score > 0 ? 'edge' : 'kept';
const verdictText: Record<Verdict, string> = { removed: '移除', partial: '部分移除', edge: '保留（首尾保护）', kept: '保留' };

const groups = computed(() => {
  const r = result.value?.report;
  if (!r) return [];
  return r.groups.map((g) => ({ ...g, verdict: verdictOf(g), share: r.totalSec ? g.durationSec / r.totalSec : 0 }));
});
const pathOf = (g: AdGroupReport) => (g.isMainDir ? g.dir : `${g.host}${g.dir}`);

/** 调试结果里第 i 个分片的地址（lines 里不以 # 开头的行，按顺序就是分片） */
const segmentUris = computed(() => result.value?.lines.filter((l) => l.text && !l.text.startsWith('#')).map((l) => l.text) ?? []);
async function addGroupToFp(g: AdGroupReport) {
  const urls = segmentUris.value.slice(g.start, g.start + g.count);
  if (!urls.length) return;
  if (!confirm(`把第 ${g.index + 1} 段的 ${urls.length} 个分片加入指纹库？以后所有影片里出现这些分片都会被移除。`)) return;
  try {
    const r = await api.admin.addFingerprints(urls);
    flash(`已加入 ${r.added} 个分片`);
    await Promise.all([refresh(), loadFp()]);
    if (result.value) await analyze();
  } catch (e) {
    flash((e as Error).message);
  }
}

// ---------- 指纹库 ----------
type FpFilter = FingerprintStatus | 'active' | '';
const fpFilters: { key: FpFilter; label: string }[] = [
  { key: 'active', label: '生效中' },
  { key: 'candidate', label: '候选' },
  { key: 'ignored', label: '已排除' },
  { key: '', label: '全部' },
];
const fpStatusText: Record<FingerprintStatus, string> = { candidate: '候选', auto: '自动认定', manual: '手动认定', ignored: '已排除' };
const fpStatusTone: Record<FingerprintStatus, string> = { candidate: '', auto: 'ad', manual: 'ad', ignored: 'faint' };
const fp = reactive({ filter: 'active' as FpFilter, q: '', page: 1 });
const fpList = ref<AdFingerprintList | null>(null);
const fpError = ref('');
async function loadFp(more = false) {
  fp.page = more ? fp.page + 1 : 1;
  try {
    const r = await api.admin.fingerprints({ status: fp.filter || undefined, q: fp.q.trim() || undefined, page: fp.page });
    fpList.value = more && fpList.value ? { ...r, items: [...fpList.value.items, ...r.items] } : r;
    fpError.value = '';
  } catch (e) {
    fpError.value = (e as Error).message;
  }
}
let fpTimer: ReturnType<typeof setTimeout> | undefined;
watch(
  () => fp.q,
  () => {
    clearTimeout(fpTimer);
    fpTimer = setTimeout(() => void loadFp(), 300);
  },
);
function setFpFilter(f: FpFilter) {
  fp.filter = f;
  void loadFp();
}
async function setFp(item: AdFingerprintItem, status: 'manual' | 'ignored' | 'candidate') {
  try {
    await api.admin.setFingerprint(item.key, status);
    await Promise.all([loadFp(), refresh()]);
  } catch (e) {
    flash((e as Error).message);
  }
}
async function removeFp(item: AdFingerprintItem) {
  if (!confirm(`从指纹库删除这个分片？\n${item.key}`)) return;
  await api.admin.deleteFingerprint(item.key);
  await Promise.all([loadFp(), refresh()]);
}
const fpCount = (f: FpFilter) => {
  const c = fpList.value?.counts;
  if (!c) return '';
  if (f === 'active') return c.auto + c.manual;
  if (f === '') return c.auto + c.manual + c.candidate + c.ignored;
  return c[f];
};

// ---------- 分组导航 ----------
const sections = computed<SectionItem[]>(() => {
  const o = overview.value;
  const r = result.value?.report;
  const c = fpList.value?.counts;
  const custom = o?.rules.filter((x) => x.enabled).length ?? 0;
  return [
    { id: 'sec-dbg', label: '调试器', ...(r ? { status: `移除 ${r.removedGroups} 段`, tone: r.removedGroups ? ('ok' as const) : ('off' as const) } : {}) },
    { id: 'sec-rules', label: '规则', status: custom ? `内置 + ${custom} 条` : '仅内置', tone: 'off' },
    {
      id: 'sec-fp',
      label: '指纹库',
      ...(o && !o.settings.fingerprint
        ? { status: '已关闭', tone: 'off' as const }
        : c
          ? { status: `${c.auto + c.manual} 生效`, tone: c.auto + c.manual ? ('ok' as const) : ('off' as const) }
          : {}),
    },
  ];
});
</script>

<template>
  <div class="container page">
    <AdminNav />
    <div class="head">
      <div>
        <h1 class="title-serif">去广告规则与调试</h1>
        <p class="faint">按 DISCONTINUITY 把 m3u8 切成若干段，逐段打分，总分达到阈值就移除；首尾两段只有自定义规则命中的分片才会移除。</p>
      </div>
      <div class="row">
        <button v-if="overview" type="button" class="btn" :class="overview.settings.enabled ? '' : 'primary'" @click="toggleGlobal">
          {{ overview.settings.enabled ? '暂停去广告' : '开启去广告' }}
        </button>
        <button v-if="overview" type="button" class="btn ghost" @click="openSettings">全局设置</button>
      </div>
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="toast" class="toast" role="status">{{ toast }}</p>
    <p v-if="overview && !overview.settings.enabled" class="paused" role="status">去广告已暂停：播放器会直接使用资源站的原始地址。</p>

    <SectionLayout :sections="sections" label="去广告分组" :width="1060">
      <!-- 调试器 -->
      <section id="sec-dbg" class="card dbg" aria-labelledby="dbg-title">
        <h2 id="dbg-title" class="h2">调试器</h2>
        <form class="dbg-form" @submit.prevent="analyze">
          <label class="field grow">
            m3u8 地址或剧集 ID
            <input v-model="dbg.input" class="input mono" placeholder="https://…/index.m3u8" required />
          </label>
          <label class="field">
            按此源的规则
            <select v-model="dbg.sourceId" class="input">
              <option :value="null">仅全局规则</option>
              <option v-for="s in sources" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
          </label>
          <div class="field">
            <span id="thr-label">阈值</span>
            <div class="stepper" role="group" aria-labelledby="thr-label">
              <button type="button" class="btn small" aria-label="降低阈值" @click="step(-10)">−</button>
              <span class="mono thr">{{ dbg.threshold }}</span>
              <button type="button" class="btn small" aria-label="提高阈值" @click="step(10)">+</button>
            </div>
          </div>
          <button type="submit" class="btn primary" :disabled="analyzing">{{ analyzing ? '分析中…' : '分析' }}</button>
        </form>
        <p v-if="dbgError" class="error-box" role="alert">{{ dbgError }}</p>

        <template v-if="result">
          <p v-if="result.note" class="faint note">{{ result.note }}</p>
          <div class="summary">
            <span>原始 <strong class="mono">{{ fmt(result.report.totalSec) }}</strong></span>
            <span>过滤后 <strong class="mono">{{ fmt(result.report.totalSec - result.report.removedSec) }}</strong></span>
            <span class="ad">移除 <strong class="mono">{{ result.report.removedGroups }}</strong> 段 · <strong class="mono">{{ result.report.removedSec }}</strong> 秒</span>
            <span class="faint">正片主目录 <span class="mono">{{ result.report.mainDir ?? '—' }}</span></span>
          </div>
          <p v-if="result.report.skipped" class="skipped" role="status">没有过滤：{{ result.report.skipped }}</p>

          <div class="strip" role="img" :aria-label="`共 ${groups.length} 段，移除 ${result.report.removedGroups} 段`">
            <div
              v-for="g in groups"
              :key="g.index"
              class="seg"
              :class="g.verdict"
              :style="{ flexGrow: Math.max(g.share, 0.02) }"
              :title="`#${g.index + 1} · ${verdictText[g.verdict]} · 得分 ${g.score} · ${g.durationSec}s`"
            >
              <span v-if="g.share > 0.04 || g.verdict !== 'kept'">{{ g.durationSec >= 60 ? fmt(g.durationSec) : `${Math.round(g.durationSec)}s` }}</span>
            </div>
          </div>

          <div class="tabs" role="tablist">
            <button type="button" role="tab" class="chip" :class="{ on: view === 'seg' }" :aria-selected="view === 'seg'" @click="view = 'seg'">分段打分</button>
            <button type="button" role="tab" class="chip" :class="{ on: view === 'raw' }" :aria-selected="view === 'raw'" @click="view = 'raw'">m3u8 对比</button>
          </div>

          <div v-if="view === 'seg'" class="table-wrap">
            <table class="table">
              <thead>
                <tr><th>段</th><th>时长 / 分片</th><th>路径</th><th>命中规则</th><th>得分</th><th>判定</th><th><span class="sr-only">操作</span></th></tr>
              </thead>
              <tbody>
                <tr v-for="g in groups" :key="g.index" :class="{ hit: g.verdict === 'removed' || g.verdict === 'partial' }">
                  <td class="mono">#{{ g.index + 1 }}<span v-if="g.edge" class="faint"> 首尾</span></td>
                  <td class="mono">{{ g.durationSec >= 60 ? fmt(g.durationSec) : `${g.durationSec}s` }} · {{ g.count }}</td>
                  <td class="mono path" :class="{ alien: !g.isMainDir }" :title="g.sample">{{ pathOf(g) }}</td>
                  <td>
                    <span v-if="!g.hits.length" class="faint">—</span>
                    <span v-for="h in g.hits" :key="h.rule" class="rule-tag mono" :title="h.detail ?? ''">{{ h.rule }} +{{ h.points }}</span>
                  </td>
                  <td class="mono">{{ g.score }}</td>
                  <td :class="`v-${g.verdict}`">{{ verdictText[g.verdict] }}</td>
                  <td>
                    <button
                      v-if="!g.isMainDir && !g.hits.some((h) => h.rule === 'R6')"
                      type="button"
                      class="btn small ghost"
                      :title="`把这一段的 ${g.count} 个分片加入指纹库`"
                      @click="addGroupToFp(g)"
                    >
                      加入指纹库
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <pre v-else class="raw mono"><span v-for="(l, i) in result.lines" :key="i" :class="{ del: l.removed }">{{ l.text }}
</span></pre>
        </template>
      </section>

      <!-- 规则 -->
      <section id="sec-rules" class="card rules" aria-labelledby="rules-title">
        <div class="row between">
          <div>
            <h2 id="rules-title" class="h2">规则</h2>
            <p v-if="overview" class="faint">内置 R1–R6 · 自定义 {{ overview.rules.length }} 条 · 阈值 {{ overview.settings.threshold }} · 单集最多移除 {{ Math.round(overview.settings.maxRemoveRatio * 100) }}%</p>
          </div>
          <button type="button" class="btn" @click="openRule()">+ 自定义规则</button>
        </div>
        <div v-if="overview" class="table-wrap">
          <table class="table">
            <thead>
              <tr><th>规则</th><th>条件</th><th>分值</th><th>范围</th><th>7 天命中</th><th>操作</th></tr>
            </thead>
            <tbody>
              <tr v-for="r in overview.builtin" :key="r.id">
                <td><span class="mono faint">{{ r.id }}</span> {{ r.name }}</td>
                <td class="faint">{{ r.desc }}</td>
                <td class="mono">+{{ r.points }}</td>
                <td class="faint">全部</td>
                <td class="mono">{{ r.hits7d }}</td>
                <td class="faint">内置</td>
              </tr>
              <tr v-for="r in overview.rules" :key="`c${r.id}`" :class="{ off: !r.enabled }">
                <td><span class="mono faint">C{{ r.id }}</span> {{ r.name }}</td>
                <td><span class="faint">{{ kindLabel[r.kind] }}</span> <code class="mono">{{ r.pattern }}</code></td>
                <td class="mono">+{{ r.points }}</td>
                <td>{{ r.sourceName ?? '全部' }}</td>
                <td class="mono">{{ r.hits7d }}</td>
                <td class="actions">
                  <button type="button" class="btn small ghost" @click="toggleRule(r)">{{ r.enabled ? '停用' : '启用' }}</button>
                  <button type="button" class="btn small ghost" @click="openRule(r)">编辑</button>
                  <button type="button" class="btn small ghost danger" @click="removeRule(r)">删除</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- 指纹库 -->
      <section id="sec-fp" class="card rules" aria-labelledby="fp-title">
        <div class="row between">
          <div>
            <h2 id="fp-title" class="h2">指纹库（R6）</h2>
            <p class="faint">
              同一条广告会插进很多部剧：不在正片目录的短段会被记下来，同一个分片出现在
              <strong class="mono">{{ overview?.settings.fingerprintMinVideos ?? 5 }}</strong> 部不同影片里就自动认定为广告。
              <template v-if="overview && !overview.settings.fingerprint"> 当前已在全局设置里关闭。</template>
            </p>
          </div>
          <label class="field fp-search">
            <span class="sr-only">搜索分片地址</span>
            <input v-model="fp.q" class="input mono" type="search" placeholder="搜索域名或路径" />
          </label>
        </div>
        <div class="tabs" role="group" aria-label="指纹状态">
          <button
            v-for="f in fpFilters"
            :key="f.key"
            type="button"
            class="chip"
            :class="{ on: fp.filter === f.key }"
            :aria-pressed="fp.filter === f.key"
            @click="setFpFilter(f.key)"
          >
            {{ f.label }} <span class="mono faint">{{ fpCount(f.key) }}</span>
          </button>
        </div>
        <p v-if="fpError" class="error-box">{{ fpError }}</p>
        <div v-else-if="fpList" class="table-wrap">
          <table class="table">
            <thead>
              <tr><th>分片</th><th>状态</th><th>影片数</th><th>出现次数</th><th>时长</th><th>最近出现</th><th>操作</th></tr>
            </thead>
            <tbody>
              <tr v-if="!fpList.items.length">
                <td colspan="7" class="faint">{{ fp.filter === 'active' ? '还没有认定的指纹。播放带广告的剧集后会逐渐积累候选。' : '没有记录' }}</td>
              </tr>
              <tr v-for="f in fpList.items" :key="f.key" :class="{ off: f.status === 'ignored' }">
                <td class="mono path" :title="f.sampleUrl">{{ f.key }}</td>
                <td :class="fpStatusTone[f.status]">{{ fpStatusText[f.status] }}</td>
                <td class="mono">{{ f.videoCount }}</td>
                <td class="mono">{{ f.seenCount }}</td>
                <td class="mono">{{ f.durationSec != null ? `${f.durationSec.toFixed(1)}s` : '—' }}</td>
                <td class="faint">{{ ago(f.lastSeenAt) }}</td>
                <td class="actions">
                  <button v-if="f.status === 'candidate' || f.status === 'ignored'" type="button" class="btn small ghost" @click="setFp(f, 'manual')">认定为广告</button>
                  <button v-if="f.status !== 'ignored'" type="button" class="btn small ghost" @click="setFp(f, 'ignored')">排除</button>
                  <button v-if="f.status === 'manual' || f.status === 'ignored'" type="button" class="btn small ghost" @click="setFp(f, 'candidate')">恢复自动</button>
                  <button type="button" class="btn small ghost danger" @click="removeFp(f)">删除</button>
                </td>
              </tr>
            </tbody>
          </table>
          <div v-if="fpList.items.length < fpList.total" class="row more">
            <button type="button" class="btn small" @click="loadFp(true)">加载更多（{{ fpList.items.length }} / {{ fpList.total }}）</button>
          </div>
        </div>
      </section>
    </SectionLayout>

    <!-- 规则表单 -->
    <div v-if="ruleOpen" class="modal" @click.self="ruleOpen = false">
      <form class="dialog card" role="dialog" aria-labelledby="rule-title" @submit.prevent="saveRule">
        <h2 id="rule-title" class="h2">{{ ruleForm.id ? '编辑规则' : '新增自定义规则' }}</h2>
        <label class="field">名称<input v-model="ruleForm.name" class="input" required maxlength="60" /></label>
        <div class="two">
          <label class="field">
            类型
            <select v-model="ruleForm.kind" class="input">
              <option value="host">域名</option>
              <option value="path">路径包含</option>
              <option value="regex">正则</option>
            </select>
          </label>
          <label class="field">分值<input v-model.number="ruleForm.points" class="input mono" type="number" min="1" max="200" required /></label>
        </div>
        <label class="field">
          条件
          <input v-model="ruleForm.pattern" class="input mono" required maxlength="300" />
          <span class="faint hint">{{ kindHint[ruleForm.kind] }}</span>
        </label>
        <label class="field">
          范围
          <select v-model="ruleForm.sourceId" class="input">
            <option :value="null">全部采集源</option>
            <option v-for="s in sources" :key="s.id" :value="s.id">仅 {{ s.name }}</option>
          </select>
        </label>
        <label class="check"><input v-model="ruleForm.enabled" type="checkbox" /> 启用</label>
        <p class="faint hint">分值达到阈值（当前 {{ overview?.settings.threshold }}）的规则单独命中就会移除分片，首尾段也一样。</p>
        <p v-if="ruleError" class="error-box" role="alert">{{ ruleError }}</p>
        <div class="row end">
          <button type="button" class="btn ghost" @click="ruleOpen = false">取消</button>
          <button type="submit" class="btn primary">保存</button>
        </div>
      </form>
    </div>

    <!-- 全局设置 -->
    <div v-if="settingsOpen" class="modal" @click.self="settingsOpen = false">
      <form class="dialog card" role="dialog" aria-labelledby="set-title" @submit.prevent="saveSettings">
        <h2 id="set-title" class="h2">去广告全局设置</h2>
        <label class="check"><input v-model="settingsForm.enabled" type="checkbox" /> 启用去广告（关闭后播放器直连资源站）</label>
        <label class="field">
          移除阈值（10–200）
          <input v-model.number="settingsForm.threshold" class="input mono" type="number" min="10" max="200" required />
          <span class="faint hint">越低越激进。默认 60：例如“路径不同 + 前后序号连续”即可移除。</span>
        </label>
        <label class="field">
          单集最多移除比例（%）
          <input v-model.number="settingsForm.ratioPct" class="input mono" type="number" min="1" max="50" required />
          <span class="faint hint">超过这个比例就认为判断有误，这一集不做过滤，避免误删正片。</span>
        </label>
        <label class="check"><input v-model="settingsForm.fingerprint" type="checkbox" /> 启用指纹库（R6）：记录疑似广告分片，并移除已认定的分片</label>
        <label class="field">
          出现在几部不同影片后自动认定（2–50）
          <input v-model.number="settingsForm.fingerprintMinVideos" class="input mono" type="number" min="2" max="50" required :disabled="!settingsForm.fingerprint" />
          <span class="faint hint">越小越快生效，但片头 logo 之类共用的片段也可能被误判；被误判的可以在指纹库里“排除”。</span>
        </label>
        <div class="row end">
          <button type="button" class="btn ghost" @click="settingsOpen = false">取消</button>
          <button type="submit" class="btn primary">保存</button>
        </div>
      </form>
    </div>
  </div>
</template>

<style scoped>
.head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
.head h1 { margin: 0 0 6px; }
.head p { margin: 0; font-size: 14px; max-width: 720px; }
.h2 { margin: 0 0 12px; font-size: 17px; }
.toast { position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); z-index: 60; margin: 0; padding: 10px 16px; border-radius: 8px; background: var(--surface-2); border: 1px solid var(--line); }
.paused { margin: 0 0 16px; padding: 10px 14px; border-radius: 8px; background: #2a2414; color: var(--warn); font-size: 14px; }
.dbg, .rules { padding: 18px; }
.dbg-form { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; }
.field { display: grid; gap: 6px; font-size: 13px; color: var(--text-2); }
.field.grow { flex: 1 1 320px; }
.stepper { display: flex; align-items: center; gap: 6px; min-height: 40px; }
.stepper .btn { min-width: 36px; }
.thr { min-width: 34px; text-align: center; color: var(--text); font-size: 15px; }
.note { margin: 14px 0 0; font-size: 13px; }
.summary { display: flex; flex-wrap: wrap; gap: 8px 22px; margin: 16px 0 10px; font-size: 14px; }
.summary .ad { color: var(--ad); }
.skipped { margin: 0 0 10px; padding: 8px 12px; border-radius: 8px; background: #2a2414; color: var(--warn); font-size: 13px; }
.strip { display: flex; gap: 2px; height: 34px; border-radius: 8px; overflow: hidden; margin-bottom: 14px; }
.seg { display: flex; align-items: center; justify-content: center; min-width: 6px; flex-basis: 0; font-size: 11px; color: var(--text-2); background: #2e3a33; overflow: hidden; white-space: nowrap; }
.seg.removed, .seg.partial { background: var(--ad); color: #0e0d0c; font-weight: 600; }
.seg.partial { background: repeating-linear-gradient(135deg, var(--ad) 0 6px, #4d5f9e 6px 12px); }
.seg.edge { background: #3a352f; }
.tabs { display: flex; gap: 4px; margin-bottom: 10px; }
.path { max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-2); }
.path.alien { color: var(--ad); }
tr.hit td { background: rgb(124 156 255 / 0.06); }
.rule-tag { display: inline-block; margin: 0 4px 2px 0; padding: 1px 6px; border-radius: 4px; background: var(--surface-2); font-size: 12px; }
.v-removed, .v-partial { color: var(--ad); font-weight: 600; }
.v-edge { color: var(--warn); }
.v-kept { color: var(--ok); }
.raw { margin: 0; max-height: 460px; overflow: auto; padding: 12px; border-radius: 8px; background: #0b0a09; font-size: 12px; line-height: 1.6; white-space: pre; }
.raw .del { color: var(--ad); text-decoration: line-through; background: rgb(124 156 255 / 0.1); }
.rules .row.between { align-items: flex-start; margin-bottom: 10px; }
.rules p { margin: 0; font-size: 13px; }
tr.off td { opacity: 0.55; }
.actions { white-space: nowrap; }
.ad { color: var(--ad); }
.fp-search { width: min(280px, 100%); }
.rules .tabs { margin: 12px 0; flex-wrap: wrap; }
.more { justify-content: center; margin-top: 12px; }
code { font-size: 12px; }
.modal { position: fixed; inset: 0; z-index: 50; display: grid; place-items: center; padding: 16px; background: rgb(0 0 0 / 0.6); }
.dialog { width: min(520px, 100%); max-height: calc(100vh - 32px); overflow: auto; padding: 20px; display: grid; gap: 14px; }
.two { display: grid; grid-template-columns: 1fr 120px; gap: 12px; }
.hint { font-size: 12px; margin: 0; }
.check { display: flex; align-items: center; gap: 8px; font-size: 14px; min-height: 32px; }
.row.end { justify-content: flex-end; }
.row.between { justify-content: space-between; }
</style>
