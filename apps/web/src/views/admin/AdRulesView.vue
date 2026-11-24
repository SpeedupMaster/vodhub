<script setup lang="ts">
import type { AdDebugResult, AdFingerprintItem, AdFingerprintList, AdGroupReport, AdRuleItem, AdRulesOverview, FingerprintStatus, SourceSummary } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { ago } from '../../lib/time.ts';
import { api, type AdRuleInput } from '../../api.ts';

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


// ---------- 顶部统计 ----------
const hits7d = computed(() => {
  const o = overview.value;
  if (!o) return 0;
  return o.builtin.reduce((n, r) => n + r.hits7d, 0) + o.rules.reduce((n, r) => n + r.hits7d, 0);
});
const fpActive = computed(() => {
  const c = fpList.value?.counts;
  return c ? c.auto + c.manual : null;
});
</script>

<template>
  <div class="a-page">
    <div class="a-head">
      <div>
        <h1>
          去广告
          <span v-if="overview" class="badge" :class="overview.settings.enabled ? 'ok' : 'warn'">
            <span class="dot" :class="overview.settings.enabled ? 'ok' : 'warn'" aria-hidden="true"></span>
            {{ overview.settings.enabled ? '运行中' : '已暂停' }}
          </span>
        </h1>
        <p class="a-sub">按 DISCONTINUITY 把 m3u8 切成若干段，逐段打分，总分达到阈值就移除；首尾两段只有自定义规则命中的分片才会移除。</p>
      </div>
      <div class="a-actions">
        <button v-if="overview" type="button" class="btn" :class="overview.settings.enabled ? '' : 'primary'" @click="toggleGlobal">
          {{ overview.settings.enabled ? '暂停去广告' : '开启去广告' }}
        </button>
        <button v-if="overview" type="button" class="btn ghost" @click="openSettings">全局设置</button>
      </div>
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="toast" class="a-toast" role="status">{{ toast }}</p>
    <div v-if="overview && !overview.settings.enabled" class="notice warn" role="status">
      <span class="dot warn" aria-hidden="true"></span>
      <span>去广告已暂停：播放器会直接使用资源站的原始地址。</span>
    </div>

    <div v-if="overview" class="stat-strip">
      <div class="stat">
        <span class="k">移除阈值</span>
        <span class="v">{{ overview.settings.threshold }}</span>
        <span class="s">一段总分达到就移除</span>
      </div>
      <div class="stat">
        <span class="k">单集上限</span>
        <span class="v">{{ Math.round(overview.settings.maxRemoveRatio * 100) }}<small>%</small></span>
        <span class="s">超过就整集不过滤</span>
      </div>
      <div class="stat">
        <span class="k">规则</span>
        <span class="v">{{ overview.builtin.length }}<small> + {{ overview.rules.filter((r) => r.enabled).length }}</small></span>
        <span class="s">内置 + 启用的自定义</span>
      </div>
      <div class="stat">
        <span class="k">7 天命中</span>
        <span class="v ad">{{ hits7d.toLocaleString() }}</span>
        <span class="s">所有规则合计</span>
      </div>
      <div class="stat">
        <span class="k">生效指纹</span>
        <span class="v" :class="{ ad: fpActive }">{{ overview.settings.fingerprint ? (fpActive ?? '—') : '关' }}</span>
        <span class="s">{{ overview.settings.fingerprint ? `${overview.settings.fingerprintMinVideos} 部影片出现即认定` : '已在全局设置里关闭' }}</span>
      </div>
    </div>

    <div class="cols">
      <!-- 调试器 -->
      <div class="col-main">
        <section class="panel" aria-labelledby="dbg-title">
          <div class="panel-h">
            <h2 id="dbg-title">调试器</h2>
            <span class="hint">输入 m3u8 地址或剧集 ID，看每一段怎么打分</span>
          </div>
          <div class="panel-b dbg">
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
                <div><span class="k">原始</span><span class="mono">{{ fmt(result.report.totalSec) }}</span></div>
                <div><span class="k">过滤后</span><span class="mono">{{ fmt(result.report.totalSec - result.report.removedSec) }}</span></div>
                <div class="ad"><span class="k">移除</span><span class="mono">{{ result.report.removedGroups }} 段 · {{ result.report.removedSec }}s</span></div>
                <div class="main-dir"><span class="k">正片主目录</span><span class="mono">{{ result.report.mainDir ?? '—' }}</span></div>
              </div>
              <div v-if="result.report.skipped" class="notice warn" role="status">
                <span class="dot warn" aria-hidden="true"></span>
                <span>没有过滤：{{ result.report.skipped }}</span>
              </div>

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
              <div class="legend faint">
                <span><i class="sw kept"></i>保留</span>
                <span><i class="sw removed"></i>移除</span>
                <span><i class="sw partial"></i>部分移除</span>
                <span><i class="sw edge"></i>首尾保护</span>
              </div>

              <div class="utabs" role="tablist">
                <button type="button" role="tab" class="utab" :class="{ on: view === 'seg' }" :aria-selected="view === 'seg'" @click="view = 'seg'">
                  分段打分 <span class="count">{{ groups.length }}</span>
                </button>
                <button type="button" role="tab" class="utab" :class="{ on: view === 'raw' }" :aria-selected="view === 'raw'" @click="view = 'raw'">m3u8 对比</button>
              </div>

              <div v-if="view === 'seg'" class="table-wrap">
                <table class="table">
                  <thead>
                    <tr><th>段</th><th>时长 / 分片</th><th>路径</th><th>命中规则</th><th class="num">得分</th><th>判定</th><th><span class="sr-only">操作</span></th></tr>
                  </thead>
                  <tbody>
                    <tr v-for="g in groups" :key="g.index" :class="{ hit: g.verdict === 'removed' || g.verdict === 'partial' }">
                      <td class="mono nowrap">#{{ g.index + 1 }}<span v-if="g.edge" class="faint"> 首尾</span></td>
                      <td class="mono nowrap">{{ g.durationSec >= 60 ? fmt(g.durationSec) : `${g.durationSec}s` }} · {{ g.count }}</td>
                      <td class="mono path" :class="{ alien: !g.isMainDir }" :title="g.sample">{{ pathOf(g) }}</td>
                      <td>
                        <span v-if="!g.hits.length" class="faint">—</span>
                        <span v-for="h in g.hits" :key="h.rule" class="rule-tag mono" :title="h.detail ?? ''">{{ h.rule }} +{{ h.points }}</span>
                      </td>
                      <td class="num mono">
                        <span class="score" :class="{ over: g.score >= dbg.threshold }">{{ g.score }}</span>
                      </td>
                      <td>
                        <span class="badge" :class="g.verdict === 'removed' || g.verdict === 'partial' ? 'ad' : g.verdict === 'edge' ? 'warn' : 'line'">{{ verdictText[g.verdict] }}</span>
                      </td>
                      <td>
                        <button
                          v-if="!g.isMainDir && !g.hits.some((h) => h.rule === 'R6')"
                          type="button"
                          class="btn small ghost nowrap"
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
            <div v-else-if="!dbgError" class="dbg-empty faint">
              分析结果会显示成一条时间轴：蓝色是要移除的广告段，灰色是保留的正片。
            </div>
          </div>
        </section>
      </div>

      <div class="col-side">
        <!-- 规则 -->
        <section class="panel" aria-labelledby="rules-title">
          <div class="panel-h">
            <h2 id="rules-title">规则 <span v-if="overview" class="count">{{ overview.builtin.length + overview.rules.length }}</span></h2>
            <div class="end"><button type="button" class="btn small" @click="openRule()">+ 自定义规则</button></div>
          </div>
          <ul v-if="overview" class="lrows panel-b rule-list">
            <li v-for="r in overview.builtin" :key="r.id" class="lrow">
              <span class="rid mono">{{ r.id }}</span>
              <div class="grow">
                <span class="t">{{ r.name }}</span>
                <span class="d wrap">{{ r.desc }}</span>
              </div>
              <div class="rnum">
                <span class="mono pts">+{{ r.points }}</span>
                <span class="faint mono" title="7 天命中">{{ r.hits7d }} 次</span>
              </div>
            </li>
            <li v-for="r in overview.rules" :key="`c${r.id}`" class="lrow" :class="{ off: !r.enabled }">
              <span class="rid mono custom">C{{ r.id }}</span>
              <div class="grow">
                <span class="t">{{ r.name }} <span v-if="!r.enabled" class="badge line">已停用</span></span>
                <span class="d"><span>{{ kindLabel[r.kind] }}</span> <code class="mono">{{ r.pattern }}</code> · {{ r.sourceName ?? '全部源' }}</span>
                <span class="acts">
                  <button type="button" class="btn small ghost" @click="toggleRule(r)">{{ r.enabled ? '停用' : '启用' }}</button>
                  <button type="button" class="btn small ghost" @click="openRule(r)">编辑</button>
                  <button type="button" class="btn small ghost danger" @click="removeRule(r)">删除</button>
                </span>
              </div>
              <div class="rnum">
                <span class="mono pts">+{{ r.points }}</span>
                <span class="faint mono" title="7 天命中">{{ r.hits7d }} 次</span>
              </div>
            </li>
          </ul>
        </section>

        <!-- 指纹库 -->
        <section class="panel" aria-labelledby="fp-title">
          <div class="panel-h">
            <h2 id="fp-title">指纹库 <span class="faint mono">R6</span></h2>
            <span v-if="overview && !overview.settings.fingerprint" class="badge line">已关闭</span>
          </div>
          <div class="panel-b fp">
            <p class="faint fp-intro">
              同一条广告会插进很多部剧：不在正片目录的短段会被记下来，同一个分片出现在
              <strong class="mono">{{ overview?.settings.fingerprintMinVideos ?? 5 }}</strong> 部不同影片里就自动认定为广告。
            </p>
            <input v-model="fp.q" class="input sm mono" type="search" placeholder="搜索域名或路径" aria-label="搜索分片地址" />
            <div class="row chips" role="group" aria-label="指纹状态">
              <button
                v-for="f in fpFilters"
                :key="f.key"
                type="button"
                class="chip"
                :class="{ on: fp.filter === f.key }"
                :aria-pressed="fp.filter === f.key"
                @click="setFpFilter(f.key)"
              >
                {{ f.label }} <span class="mono cnt">{{ fpCount(f.key) }}</span>
              </button>
            </div>
            <p v-if="fpError" class="error-box">{{ fpError }}</p>
            <ul v-else-if="fpList" class="lrows">
              <li v-if="!fpList.items.length" class="lrow faint">
                {{ fp.filter === 'active' ? '还没有认定的指纹。播放带广告的剧集后会逐渐积累候选。' : '没有记录' }}
              </li>
              <li v-for="f in fpList.items" :key="f.key" class="lrow" :class="{ off: f.status === 'ignored' }">
                <div class="grow">
                  <span class="t mono fp-key" :title="f.sampleUrl">{{ f.key }}</span>
                  <span class="d">
                    <span class="badge" :class="fpStatusTone[f.status] === 'ad' ? 'ad' : 'line'">{{ fpStatusText[f.status] }}</span>
                    {{ f.videoCount }} 部影片 · 出现 {{ f.seenCount }} 次 · {{ f.durationSec != null ? `${f.durationSec.toFixed(1)}s` : '—' }} · {{ ago(f.lastSeenAt) }}
                  </span>
                  <span class="acts">
                    <button v-if="f.status === 'candidate' || f.status === 'ignored'" type="button" class="btn small ghost" @click="setFp(f, 'manual')">认定为广告</button>
                    <button v-if="f.status !== 'ignored'" type="button" class="btn small ghost" @click="setFp(f, 'ignored')">排除</button>
                    <button v-if="f.status === 'manual' || f.status === 'ignored'" type="button" class="btn small ghost" @click="setFp(f, 'candidate')">恢复自动</button>
                    <button type="button" class="btn small ghost danger" @click="removeFp(f)">删除</button>
                  </span>
                </div>
              </li>
            </ul>
            <button v-if="fpList && fpList.items.length < fpList.total" type="button" class="btn small more" @click="loadFp(true)">
              加载更多（{{ fpList.items.length }} / {{ fpList.total }}）
            </button>
          </div>
        </section>
      </div>
    </div>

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
.nowrap { white-space: nowrap; }
.num { text-align: right; }
.cnt { font-size: 12px; color: var(--text-3); }
.chips { gap: 4px; }
.chips .chip { font-size: 13px; gap: 6px; }
code { font-size: 12px; }
.field { display: grid; gap: 6px; font-size: 13px; color: var(--text-2); }
.hint { font-size: 12px; margin: 0; }
.check { display: flex; align-items: center; gap: 8px; font-size: 14px; min-height: 32px; }

/* 调试器 */
.dbg { display: grid; gap: 14px; }
.dbg-form { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; }
.field.grow { flex: 1 1 200px; }
.stepper { display: flex; align-items: center; gap: 6px; min-height: 40px; }
.stepper .btn { min-width: 36px; }
.thr { min-width: 34px; text-align: center; color: var(--text); font-size: 15px; }
.note { margin: 0; font-size: 13px; }
.dbg-empty { padding: 28px 16px; border: 1px dashed var(--line); border-radius: 10px; text-align: center; font-size: 13px; }
.summary { display: flex; flex-wrap: wrap; gap: 8px 28px; }
.summary > div { display: grid; gap: 1px; }
.summary .k { font-size: 12px; color: var(--text-3); }
.summary .mono { font-size: 16px; font-weight: 600; }
.summary .ad .mono { color: var(--ad-text); }
.summary .main-dir .mono { font-size: 13px; font-weight: 400; color: var(--text-2); }
.strip { display: flex; gap: 2px; height: 34px; border-radius: 8px; overflow: hidden; }
.seg { display: flex; align-items: center; justify-content: center; min-width: 6px; flex-basis: 0; font-size: 11px; color: var(--text-2); background: #2e3a33; overflow: hidden; white-space: nowrap; }
.seg.removed, .seg.partial { background: var(--ad); color: #0e0d0c; font-weight: 600; }
.seg.partial { background: repeating-linear-gradient(135deg, var(--ad) 0 6px, #4d5f9e 6px 12px); }
.seg.edge { background: #3a352f; }
.legend { display: flex; flex-wrap: wrap; gap: 4px 16px; font-size: 12px; margin-top: -6px; }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.sw { width: 10px; height: 10px; border-radius: 2px; background: #2e3a33; }
.sw.removed { background: var(--ad); }
.sw.partial { background: repeating-linear-gradient(135deg, var(--ad) 0 3px, #4d5f9e 3px 6px); }
.sw.edge { background: #3a352f; }
.path { max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-2); }
.path.alien { color: var(--ad-text); }
tr.hit td { background: rgb(124 156 255 / 0.06); }
.rule-tag { display: inline-block; margin: 0 4px 2px 0; padding: 1px 6px; border-radius: 4px; background: var(--surface-2); font-size: 12px; }
.score.over { color: var(--ad-text); font-weight: 600; }
.raw { margin: 0; max-height: 460px; overflow: auto; padding: 12px; border-radius: 8px; background: #0b0a09; font-size: 12px; line-height: 1.6; white-space: pre; }
.raw .del { color: var(--ad-text); text-decoration: line-through; background: rgb(124 156 255 / 0.1); }

/* 规则与指纹：侧栏里的列表行 */
.rule-list .lrow, .fp .lrow { align-items: flex-start; }
.lrow.off .t, .lrow.off .d { opacity: 0.55; }
.lrow .d.wrap { white-space: normal; }
.rid { flex: none; min-width: 34px; margin-top: 2px; padding: 0 6px; border-radius: 4px; background: var(--surface-2); color: var(--text-2); font-size: 12px; text-align: center; }
.rid.custom { background: var(--tint-ad); color: var(--ad-text); }
.rnum { flex: none; display: grid; justify-items: end; font-size: 12px; line-height: 1.5; }
.pts { font-size: 13px; color: var(--text); }
.acts { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
.acts .btn { min-height: 28px; padding: 0 8px; font-size: 12px; }
.fp { display: grid; gap: 10px; }
.fp-intro { margin: 0; font-size: 12px; }
.fp-key { font-size: 12px; font-weight: 400; }
.fp .d { display: flex; align-items: center; gap: 6px; white-space: normal; flex-wrap: wrap; }
.fp .d .badge { height: 18px; font-size: 11px; padding: 0 7px; }
.more { justify-self: center; }

/* 弹窗 */
.modal { position: fixed; inset: 0; z-index: 50; display: grid; place-items: center; padding: 16px; background: rgb(0 0 0 / 0.65); backdrop-filter: blur(6px); }
.dialog { width: min(520px, 100%); max-height: calc(100vh - 32px); overflow: auto; padding: 22px 24px; display: grid; gap: 14px; border-radius: var(--r-lg); box-shadow: var(--shadow-lg), var(--rim); }
.dialog .h2 { margin: 0; font-size: 18px; }
.two { display: grid; grid-template-columns: 1fr 120px; gap: 12px; }
.row.end { justify-content: flex-end; }
</style>
