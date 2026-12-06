<script setup lang="ts">
import type { AdDebugResult, AdGroupReport, AdRuleItem, AdRulesOverview, SourceSummary } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { api, type AdRuleInput } from '../../api.ts';
import AdminSheet from '../../components/admin/AdminSheet.vue';
import { computeAdHits7d, visibleBuiltinAdRules } from '../../lib/adminHelpers.ts';

const overview = ref<AdRulesOverview | null>(null);
const sources = ref<SourceSummary[]>([]);
const error = ref('');
const toast = ref('');
const activeTab = ref<'rules' | 'debug'>('rules');
const deleteConfirmId = ref<number | null>(null);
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
});
onBeforeUnmount(() => clearTimeout(toastTimer));

const builtinRules = computed(() => (overview.value ? visibleBuiltinAdRules(overview.value.builtin) : []));
const enabledCustomCount = computed(() => overview.value?.rules.filter((r) => r.enabled).length ?? 0);
const hits7d = computed(() => (overview.value ? computeAdHits7d(overview.value.builtin, overview.value.rules) : 0));

// ---------- 全局参数弹窗（不含已移除的指纹库参数） ----------
const settingsForm = reactive({ enabled: true, threshold: 60, ratioPct: 10 });
const settingsOpen = ref(false);
function openSettings() {
  const s = overview.value!.settings;
  Object.assign(settingsForm, {
    enabled: s.enabled,
    threshold: s.threshold,
    ratioPct: Math.round(s.maxRemoveRatio * 100),
  });
  settingsOpen.value = true;
}
async function saveSettings() {
  try {
    await api.admin.saveAdSettings({
      enabled: settingsForm.enabled,
      threshold: Number(settingsForm.threshold),
      maxRemoveRatio: Number(settingsForm.ratioPct) / 100,
    });
    settingsOpen.value = false;
    flash('参数已保存，新的播放请求立即生效');
    await refresh();
  } catch (e) {
    flash((e as Error).message);
  }
}
async function toggleGlobal() {
  if (!overview.value) return;
  try {
    await api.admin.saveAdSettings({ enabled: !overview.value.settings.enabled });
    await refresh();
    flash(overview.value.settings.enabled ? '去广告已开启' : '去广告已暂停');
  } catch (e) {
    flash((e as Error).message);
  }
}

// ---------- 自定义规则 ----------
const kindLabel: Record<AdRuleItem['kind'], string> = { host: '域名', path: '路径包含', regex: '正则' };
const kindHint: Record<AdRuleItem['kind'], string> = {
  host: '例如 ads.example.com，子域名也算命中',
  path: '分片地址里包含这段文字就算命中，例如 /adjump/',
  regex: '对完整分片地址做正则匹配，例如 /ad_\\d+\\.ts$',
};
const emptyRule = (): AdRuleInput & { id: number | null } => ({
  id: null,
  name: '',
  kind: 'path',
  pattern: '',
  points: 100,
  sourceId: null,
  enabled: true,
});
const ruleForm = reactive(emptyRule());
const ruleOpen = ref(false);
const ruleError = ref('');

function openRule(r?: AdRuleItem) {
  Object.assign(
    ruleForm,
    emptyRule(),
    r ? { id: r.id, name: r.name, kind: r.kind, pattern: r.pattern, points: r.points, sourceId: r.sourceId, enabled: r.enabled } : {},
  );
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

async function confirmRemoveRule(r: AdRuleItem) {
  try {
    await api.admin.deleteAdRule(r.id);
    deleteConfirmId.value = null;
    flash(`已删除规则「${r.name}」`);
    await refresh();
  } catch (e) {
    flash((e as Error).message);
  }
}

// ---------- m3u8 调试器（按需切换，无「加入指纹库」列） ----------
const dbg = reactive({ input: '', sourceId: null as number | null, threshold: 60 });
const result = ref<AdDebugResult | null>(null);
const analyzing = ref(false);
const dbgError = ref('');
const dbgView = ref<'seg' | 'raw'>('seg');

const fmt = (sec: number) => {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
};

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
</script>

<template>
  <div class="a-stack">
    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="toast" class="a-toast" role="status">{{ toast }}</p>
    <p v-if="!overview && !error" class="empty">加载中…</p>

    <template v-if="overview">
      <!-- 顶部去广告运行带 -->
      <section class="status-ribbon" aria-label="去广告状态">
        <div class="ribbon-metrics">
          <div class="rm">
            <span class="rm-k">当前状态</span>
            <span class="rm-v" :class="overview.settings.enabled ? 'ok' : 'warn'">
              {{ overview.settings.enabled ? '运行中' : '已暂停' }}
            </span>
          </div>
          <span class="ribbon-sep" aria-hidden="true"></span>
          <div class="rm">
            <span class="rm-k">移除阈值</span>
            <span class="rm-v">{{ overview.settings.threshold }}</span>
          </div>
          <span class="ribbon-sep" aria-hidden="true"></span>
          <div class="rm">
            <span class="rm-k">单集上限</span>
            <span class="rm-v">{{ Math.round(overview.settings.maxRemoveRatio * 100) }}<small>%</small></span>
          </div>
          <span class="ribbon-sep" aria-hidden="true"></span>
          <div class="rm">
            <span class="rm-k">启用规则</span>
            <span class="rm-v">{{ builtinRules.length }}<small> + {{ enabledCustomCount }}</small></span>
          </div>
          <span class="ribbon-sep" aria-hidden="true"></span>
          <div class="rm">
            <span class="rm-k">7 天命中</span>
            <span class="rm-v ad">{{ hits7d.toLocaleString() }}</span>
          </div>
        </div>
        <div class="ribbon-actions">
          <button type="button" class="btn" :class="overview.settings.enabled ? '' : 'primary'" @click="toggleGlobal">
            {{ overview.settings.enabled ? '暂停去广告' : '开启去广告' }}
          </button>
          <button type="button" class="btn ghost" @click="openSettings">参数设置</button>
        </div>
      </section>

      <div v-if="!overview.settings.enabled" class="notice warn" role="status">
        <span class="dot warn" aria-hidden="true"></span>
        <span>去广告已暂停：播放器将直接使用资源站的原始播放地址。</span>
      </div>

      <!-- 二级分段：规则管理（默认） / m3u8 调试器（按需切入） -->
      <div class="ctrl-bar">
        <div class="chip-group" role="tablist" aria-label="去广告视图">
          <button type="button" role="tab" class="chip" :class="{ on: activeTab === 'rules' }" :aria-selected="activeTab === 'rules'" @click="activeTab = 'rules'">
            规则管理<span class="cnt">{{ overview.rules.length }}</span>
          </button>
          <button type="button" role="tab" class="chip" :class="{ on: activeTab === 'debug' }" :aria-selected="activeTab === 'debug'" @click="activeTab = 'debug'">
            m3u8 调试器
          </button>
        </div>
        <button v-if="activeTab === 'rules'" type="button" class="btn small primary" @click="openRule()">+ 新增自定义规则</button>
      </div>

      <!-- 分段一：规则管理 -->
      <template v-if="activeTab === 'rules'">
        <section class="cinema-card" aria-labelledby="custom-h">
          <div class="card-h">
            <h2 id="custom-h">自定义规则 <span class="cnt-pill">{{ overview.rules.length }}</span></h2>
            <span class="end hint">分值达到阈值（{{ overview.settings.threshold }}）单独命中即可移除分片</span>
          </div>
          <ul class="c-list">
            <li v-for="r in overview.rules" :key="r.id" class="rule-item" :class="{ off: !r.enabled }">
              <div class="rule-main">
                <span class="rid mono custom">C{{ r.id }}</span>
                <div class="c-grow">
                  <span class="c-t">
                    {{ r.name }}
                    <span v-if="!r.enabled" class="badge line">已停用</span>
                  </span>
                  <span class="c-d wrap">
                    {{ kindLabel[r.kind] }} <code class="mono">{{ r.pattern }}</code> · {{ r.sourceName ?? '全部源' }}
                  </span>
                </div>
                <div class="rnum">
                  <span class="mono pts">+{{ r.points }}</span>
                  <span class="faint mono">{{ r.hits7d }} 次/7d</span>
                </div>
                <div class="c-acts">
                  <button type="button" class="btn small ghost" @click="toggleRule(r)">{{ r.enabled ? '停用' : '启用' }}</button>
                  <button type="button" class="btn small ghost" @click="openRule(r)">编辑</button>
                  <button type="button" class="btn small ghost danger" @click="deleteConfirmId = deleteConfirmId === r.id ? null : r.id">删除</button>
                </div>
              </div>
              <div v-if="deleteConfirmId === r.id" class="inline-confirm" role="alert">
                <span class="ic-text">确定删除规则「{{ r.name }}」？</span>
                <div class="ic-acts">
                  <button type="button" class="btn small ghost" @click="deleteConfirmId = null">取消</button>
                  <button type="button" class="btn small danger" @click="confirmRemoveRule(r)">确认删除</button>
                </div>
              </div>
            </li>
            <li v-if="!overview.rules.length" class="c-row faint">
              还没有自定义规则，内置启发式规则已在自动工作；遇到漏网广告可点右上角「+ 新增自定义规则」。
            </li>
          </ul>
        </section>

        <!-- 默认折叠的内置打分规则（R1–R5，过滤 R6） -->
        <details class="cinema-card builtin-details">
          <summary class="card-h builtin-sum">
            <span>内置打分规则（R1–R5） <span class="cnt-pill">{{ builtinRules.length }}</span></span>
            <span class="end hint">点击展开查看分值与 7 天命中</span>
          </summary>
          <ul class="c-list">
            <li v-for="r in builtinRules" :key="r.id" class="c-row">
              <span class="rid mono">{{ r.id }}</span>
              <div class="c-grow">
                <span class="c-t">{{ r.name }}</span>
                <span class="c-d wrap">{{ r.desc }}</span>
              </div>
              <div class="rnum">
                <span class="mono pts">+{{ r.points }}</span>
                <span class="faint mono">{{ r.hits7d }} 次</span>
              </div>
            </li>
          </ul>
        </details>
      </template>

      <!-- 分段二：m3u8 调试器（按需切入） -->
      <section v-else class="cinema-card" aria-labelledby="dbg-h">
        <div class="card-h">
          <h2 id="dbg-h">m3u8 调试器</h2>
          <span class="end hint">输入 m3u8 地址或剧集 ID，查看逐段打分与移除结果</span>
        </div>
        <div class="card-b dbg">
          <form class="dbg-form" @submit.prevent="analyze">
            <label class="field grow">
              m3u8 地址或剧集 ID
              <input v-model="dbg.input" class="input mono" placeholder="https://…/index.m3u8 或剧集 ID" required />
            </label>
            <label class="field">
              按此源规则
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
              <span>未执行过滤：{{ result.report.skipped }}</span>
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

            <div class="chip-group" role="tablist">
              <button type="button" role="tab" class="chip" :class="{ on: dbgView === 'seg' }" @click="dbgView = 'seg'">
                分段打分<span class="cnt">{{ groups.length }}</span>
              </button>
              <button type="button" role="tab" class="chip" :class="{ on: dbgView === 'raw' }" @click="dbgView = 'raw'">m3u8 对比</button>
            </div>

            <div v-if="dbgView === 'seg'" class="table-wrap">
              <table class="table">
                <thead>
                  <tr><th>段</th><th>时长 / 分片</th><th>路径</th><th>命中规则</th><th class="num">得分</th><th>判定</th></tr>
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
                    <td class="num mono"><span :class="{ over: g.score >= dbg.threshold }">{{ g.score }}</span></td>
                    <td>
                      <span class="badge" :class="g.verdict === 'removed' || g.verdict === 'partial' ? 'ad' : g.verdict === 'edge' ? 'warn' : 'line'">
                        {{ verdictText[g.verdict] }}
                      </span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <pre v-else class="raw mono"><span v-for="(l, i) in result.lines" :key="i" :class="{ del: l.removed }">{{ l.text }}
</span></pre>
          </template>
          <div v-else-if="!dbgError" class="dbg-empty faint">
            输入地址点「分析」后，会生成分段广告时间轴与详细打分。
          </div>
        </div>
      </section>
    </template>

    <!-- 新增 / 编辑规则弹窗 -->
    <AdminSheet :open="ruleOpen" :title="ruleForm.id ? '编辑自定义规则' : '新增自定义规则'" :width="500" @close="ruleOpen = false">
      <form id="ad-rule-form" class="s-form" @submit.prevent="saveRule">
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
          匹配条件
          <input v-model="ruleForm.pattern" class="input mono" required maxlength="300" />
          <span class="faint hint">{{ kindHint[ruleForm.kind] }}</span>
        </label>
        <label class="field">
          适用范围
          <select v-model="ruleForm.sourceId" class="input">
            <option :value="null">全部采集源</option>
            <option v-for="s in sources" :key="s.id" :value="s.id">仅 {{ s.name }}</option>
          </select>
        </label>
        <label class="check"><input v-model="ruleForm.enabled" type="checkbox" /> 启用此规则</label>
        <p v-if="ruleError" class="error-box" role="alert">{{ ruleError }}</p>
      </form>
      <template #footer>
        <span class="faint" style="font-size: 12px">当前移除阈值：{{ overview?.settings.threshold }}</span>
        <div class="row">
          <button type="button" class="btn small ghost" @click="ruleOpen = false">取消</button>
          <button type="submit" form="ad-rule-form" class="btn small primary">保存</button>
        </div>
      </template>
    </AdminSheet>

    <!-- 全局参数设置弹窗（精简 3 项，无指纹库参数） -->
    <AdminSheet :open="settingsOpen" title="去广告参数设置" :width="440" @close="settingsOpen = false">
      <form id="ad-settings-form" class="s-form" @submit.prevent="saveSettings">
        <label class="check"><input v-model="settingsForm.enabled" type="checkbox" /> 启用去广告（关闭后播放器直连资源站）</label>
        <label class="field">
          移除阈值（10–200）
          <input v-model.number="settingsForm.threshold" class="input mono" type="number" min="10" max="200" required />
          <span class="faint hint">越低越激进，默认 60。</span>
        </label>
        <label class="field">
          单集最多移除比例（%）
          <input v-model.number="settingsForm.ratioPct" class="input mono" type="number" min="1" max="50" required />
          <span class="faint hint">超过比例则认为误判，该集不执行过滤以保护正片。</span>
        </label>
      </form>
      <template #footer>
        <span></span>
        <div class="row">
          <button type="button" class="btn small ghost" @click="settingsOpen = false">取消</button>
          <button type="submit" form="ad-settings-form" class="btn small primary">保存</button>
        </div>
      </template>
    </AdminSheet>
  </div>
</template>

<style scoped>
.rule-item {
  display: grid;
  gap: 10px;
  padding: 12px 0;
  border-top: 1px solid var(--row-line);
}
.rule-item:first-child { border-top: 0; }
.rule-item.off .c-t, .rule-item.off .c-d { opacity: 0.55; }
.rule-main { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.rid {
  flex: none;
  min-width: 36px;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--surface-2);
  color: var(--text-2);
  font-size: 12px;
  text-align: center;
}
.rid.custom { background: var(--tint-ad); color: var(--ad-text); }
.rnum { flex: none; display: grid; justify-items: end; font-size: 12px; line-height: 1.45; }
.pts { font-size: 13.5px; color: var(--text); font-weight: 600; }

.builtin-details { overflow: hidden; }
.builtin-sum { list-style: none; cursor: pointer; font-size: 14.5px; font-weight: 600; }
.builtin-sum::-webkit-details-marker { display: none; }
.builtin-details:not([open]) .builtin-sum { border-bottom: 0; }

.dbg { display: grid; gap: 14px; }
.dbg-form { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; }
.field.grow { flex: 1 1 240px; }
.stepper { display: flex; align-items: center; gap: 6px; min-height: 40px; }
.stepper .btn { min-width: 34px; }
.thr { min-width: 34px; text-align: center; font-size: 14.5px; }
.note { margin: 0; font-size: 13px; }
.dbg-empty { padding: 28px 16px; border: 1px dashed var(--line); border-radius: var(--radius); text-align: center; font-size: 13px; }
.summary { display: flex; flex-wrap: wrap; gap: 10px 26px; }
.summary > div { display: grid; gap: 2px; }
.summary .k { font-size: 12px; color: var(--text-3); }
.summary .mono { font-size: 16px; font-weight: 600; }
.summary .ad .mono { color: var(--ad-text); }
.summary .main-dir .mono { font-size: 13px; font-weight: 400; color: var(--text-2); }
.strip { display: flex; gap: 2px; height: 34px; border-radius: var(--r-sm); overflow: hidden; }
.seg { display: flex; align-items: center; justify-content: center; min-width: 6px; flex-basis: 0; font-size: 11px; color: var(--text-2); background: #2e3a33; overflow: hidden; white-space: nowrap; }
.seg.removed, .seg.partial { background: var(--ad); color: var(--bg); font-weight: 600; }
.seg.partial { background: repeating-linear-gradient(135deg, var(--ad) 0 6px, #4d5f9e 6px 12px); }
.seg.edge { background: var(--line-strong); }
.legend { display: flex; flex-wrap: wrap; gap: 4px 16px; font-size: 12px; }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.sw { width: 10px; height: 10px; border-radius: 2px; background: #2e3a33; }
.sw.removed { background: var(--ad); }
.sw.partial { background: repeating-linear-gradient(135deg, var(--ad) 0 3px, #4d5f9e 3px 6px); }
.sw.edge { background: var(--line-strong); }
.nowrap { white-space: nowrap; }
.num { text-align: right; }
.path { max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-2); }
.path.alien { color: var(--ad-text); }
tr.hit td { background: rgb(130 159 255 / 0.06); }
.rule-tag { display: inline-block; margin: 0 4px 2px 0; padding: 1px 6px; border-radius: 4px; background: var(--surface-2); font-size: 12px; }
.over { color: var(--ad-text); font-weight: 600; }
.raw { margin: 0; max-height: 440px; overflow: auto; padding: 12px; border-radius: var(--r-sm); background: var(--bg); font-size: 12px; line-height: 1.6; white-space: pre; }
.raw .del { color: var(--ad-text); text-decoration: line-through; background: rgb(130 159 255 / 0.1); }

.s-form { display: grid; gap: 14px; }
.two { display: grid; grid-template-columns: 1fr 120px; gap: 12px; }
.hint { font-size: 12px; }
</style>
