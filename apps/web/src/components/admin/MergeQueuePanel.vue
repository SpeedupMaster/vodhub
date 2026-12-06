<script setup lang="ts">
import type { MergeCandidateItem, MergeCandidateList, MergeFieldOrigin, MergePreview, MergeSide } from '@vodhub/shared';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api } from '../../api.ts';
import { formatRating, withImgWidth } from '../../lib/homeHelpers.ts';

const props = defineProps<{
  active: boolean;
  /** 父级是否打开了影片详情抽屉（打开时屏蔽合并页快捷键） */
  blocked?: boolean;
}>();

const emit = defineEmits<{
  flash: [msg: string];
  'pending-change': [count: number];
  merged: [];
}>();

const merges = ref<MergeCandidateList | null>(null);
const skipped = ref(new Set<number>());
const busy = ref(false);
const scanning = ref(false);
const savingMergeOpt = ref(false);
const autoMergeSafe = computed(() => merges.value?.autoMergeSafe ?? true);

const mergeFilter = ref<'all' | 'safe' | 'review'>('all');
const mergeSearch = ref('');
const keepSide = ref<'target' | 'video'>('target');
const descExpanded = ref(false);
const brokenPosters = ref(new Set<string>());
const lastClickedId = ref<number | null>(null);
const mqListEl = ref<HTMLUListElement | null>(null);

const queue = computed(() => merges.value?.items.filter((i) => !skipped.value.has(i.id)) ?? []);
const safeItems = computed(() => queue.value.filter((i) => i.safe));
const reviewItems = computed(() => queue.value.filter((i) => !i.safe));
const staleItems = computed(() => queue.value.filter((i) => i.stale));

const filteredQueue = computed(() => {
  const kw = mergeSearch.value.trim().toLowerCase();
  return queue.value.filter((i) => {
    if (mergeFilter.value === 'safe' && !i.safe) return false;
    if (mergeFilter.value === 'review' && i.safe) return false;
    if (!kw) return true;
    const hay = [
      i.target.title,
      i.video.title,
      String(i.target.id),
      String(i.video.id),
      i.target.category ?? '',
      i.video.category ?? '',
      ...i.reasons,
      ...i.cautionReasons,
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(kw);
  });
});

const curMergeId = ref<number | null>(null);
const curMerge = computed(
  () => filteredQueue.value.find((i) => i.id === curMergeId.value) ?? filteredQueue.value[0] ?? null,
);

watch(
  () => curMerge.value?.id,
  () => {
    keepSide.value = 'target';
    descExpanded.value = false;
  },
);

const selectedIds = ref<Set<number>>(new Set());
const batchConfirm = ref<'merge' | 'reject' | null>(null);
const batchBusy = ref(false);

const allSafeSelected = computed(
  () => safeItems.value.length > 0 && safeItems.value.every((i) => selectedIds.value.has(i.id)),
);
const allVisibleSelected = computed(
  () => filteredQueue.value.length > 0 && filteredQueue.value.every((i) => selectedIds.value.has(i.id)),
);
const selectedList = computed(() => queue.value.filter((i) => selectedIds.value.has(i.id)));

watch(queue, (items) => {
  const valid = new Set(items.map((i) => i.id));
  const next = new Set<number>();
  for (const id of selectedIds.value) {
    if (valid.has(id)) next.add(id);
  }
  if (next.size !== selectedIds.value.size) {
    selectedIds.value = next;
    if (next.size === 0) batchConfirm.value = null;
  }
});

function toggleSelect(id: number, shiftKey = false) {
  const next = new Set(selectedIds.value);
  if (shiftKey && lastClickedId.value != null && lastClickedId.value !== id) {
    const ids = filteredQueue.value.map((i) => i.id);
    const a = ids.indexOf(lastClickedId.value);
    const b = ids.indexOf(id);
    if (a !== -1 && b !== -1) {
      const [lo, hi] = a < b ? [a, b] : [b, a];
      const shouldSelect = !next.has(id);
      for (let k = lo; k <= hi; k++) {
        if (shouldSelect) next.add(ids[k]!);
        else next.delete(ids[k]!);
      }
      selectedIds.value = next;
      lastClickedId.value = id;
      batchConfirm.value = null;
      return;
    }
  }
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selectedIds.value = next;
  lastClickedId.value = id;
  batchConfirm.value = null;
}

function toggleSelectAllSafe() {
  if (allSafeSelected.value) {
    const next = new Set(selectedIds.value);
    for (const i of safeItems.value) next.delete(i.id);
    selectedIds.value = next;
  } else {
    selectedIds.value = new Set(safeItems.value.map((i) => i.id));
  }
  batchConfirm.value = null;
}

function toggleSelectVisible() {
  const next = new Set(selectedIds.value);
  if (allVisibleSelected.value) {
    for (const i of filteredQueue.value) next.delete(i.id);
  } else {
    for (const i of filteredQueue.value) next.add(i.id);
  }
  selectedIds.value = next;
  batchConfirm.value = null;
}

function clearSelection() {
  selectedIds.value = new Set();
  batchConfirm.value = null;
}

function restoreSkipped() {
  skipped.value = new Set();
}

function selectMergeItem(id: number) {
  curMergeId.value = id;
  void nextTick().then(() => {
    const el = mqListEl.value?.querySelector<HTMLElement>(`[data-merge-id="${id}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  });
}

function stepQueue(delta: number) {
  const items = filteredQueue.value;
  if (!items.length) return;
  const idx = curMerge.value ? items.findIndex((x) => x.id === curMerge.value!.id) : -1;
  const nextIdx = idx === -1 ? 0 : Math.max(0, Math.min(items.length - 1, idx + delta));
  selectMergeItem(items[nextIdx]!.id);
}

function skip(i: MergeCandidateItem) {
  const idx = filteredQueue.value.findIndex((x) => x.id === i.id);
  const nextSkipped = new Set(skipped.value);
  nextSkipped.add(i.id);
  skipped.value = nextSkipped;
  const nextSel = new Set(selectedIds.value);
  nextSel.delete(i.id);
  selectedIds.value = nextSel;
  curMergeId.value = filteredQueue.value[idx]?.id ?? filteredQueue.value[0]?.id ?? null;
}

function onMergeKey(e: KeyboardEvent) {
  if (
    !props.active ||
    props.blocked ||
    busy.value ||
    batchBusy.value ||
    batchConfirm.value ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey
  )
    return;
  const t = e.target as HTMLElement | null;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  const i = curMerge.value;
  if (!i) return;
  if (e.key === 'ArrowDown') {
    stepQueue(1);
    e.preventDefault();
    return;
  }
  if (e.key === 'ArrowUp') {
    stepQueue(-1);
    e.preventDefault();
    return;
  }
  if (e.key === ' ') {
    toggleSelect(i.id);
    e.preventDefault();
    return;
  }
  const k = e.key.toLowerCase();
  if (k === 'j') skip(i);
  else if (k === 'n') void resolve(i, 'reject');
  else if (k === 's') keepSide.value = keepSide.value === 'target' ? 'video' : 'target';
  else if (k === 'm') void resolve(i, 'merge', keepSide.value);
  else return;
  e.preventDefault();
}

async function loadMerges() {
  try {
    merges.value = await api.admin.merges(200);
    emit('pending-change', merges.value.pending);
  } catch (e) {
    emit('flash', (e as Error).message);
  }
}

async function toggleAutoMergeSafe() {
  if (savingMergeOpt.value) return;
  const next = !autoMergeSafe.value;
  savingMergeOpt.value = true;
  try {
    const res = await api.admin.setMergeSettings({ autoMergeSafe: next });
    if (merges.value) merges.value = { ...merges.value, autoMergeSafe: res.autoMergeSafe };
    emit(
      'flash',
      res.autoMergeSafe ? '已开启：定时扫描与采集后将自动合并安全项' : '已关闭：安全项将留在队列中等待人工确认',
    );
  } catch (e) {
    emit('flash', (e as Error).message);
  } finally {
    savingMergeOpt.value = false;
  }
}

async function scan() {
  scanning.value = true;
  try {
    const r = await api.admin.scanMerges(autoMergeSafe.value);
    const parts: string[] = [];
    if (r.cleaned > 0) parts.push(`已清理 ${r.cleaned} 条失效/误报项`);
    if (r.autoMerged > 0) parts.push(`已自动合并 ${r.autoMerged} 条安全项`);
    if (r.scanned > 0) parts.push(`检查了 ${r.scanned} 部新影片，新增 ${r.found} 条待确认`);
    emit('flash', parts.length ? parts.join('，') : '队列已是最新，没有需要清理或合并的条目');
    await loadMerges();
    if (r.autoMerged > 0 || r.cleaned > 0 || r.found > 0) emit('merged');
  } catch (e) {
    emit('flash', (e as Error).message);
  } finally {
    scanning.value = false;
  }
}

async function resolve(
  item: MergeCandidateItem,
  action: 'merge' | 'reject',
  keep: 'target' | 'video' = keepSide.value,
) {
  busy.value = true;
  batchConfirm.value = null;
  const idx = filteredQueue.value.findIndex((x) => x.id === item.id);
  try {
    await api.admin.resolveMerge(item.id, action, keep, 'smart');
    if (action === 'merge') {
      const keptId = keep === 'target' ? item.target.id : item.video.id;
      const pv = keep === 'target' ? item.preview : item.previewKeepVideo;
      emit('flash', `已智能互补融合至 #${keptId}「${pv.title}」`);
    } else emit('flash', '已标记为不是同一部，后续不再提示');
    await loadMerges();
    emit('merged');
    curMergeId.value = filteredQueue.value[idx]?.id ?? filteredQueue.value[0]?.id ?? null;
  } catch (e) {
    emit('flash', (e as Error).message);
  } finally {
    busy.value = false;
  }
}

async function runBatch(action: 'merge' | 'reject') {
  const ids = selectedList.value.map((i) => i.id);
  if (!ids.length) return;
  batchBusy.value = true;
  batchConfirm.value = null;
  try {
    const res = await api.admin.batchMerges(ids, action, 'smart');
    selectedIds.value = new Set();
    const parts: string[] = [];
    if (action === 'merge') parts.push(`已智能合并 ${res.merged} 条`);
    else parts.push(`已标记 ${res.rejected} 条非同一部`);
    if (res.skipped > 0) parts.push(`跳过 ${res.skipped} 条已连锁处理`);
    if (res.failed.length > 0) parts.push(`失败 ${res.failed.length} 条`);
    emit('flash', parts.join('，'));
    await loadMerges();
    emit('merged');
    curMergeId.value = filteredQueue.value[0]?.id ?? null;
  } catch (e) {
    emit('flash', (e as Error).message);
  } finally {
    batchBusy.value = false;
  }
}

type PreviewFieldKey = keyof MergePreview['fields'];

const FIELDS: { key: keyof MergeSide; label: string; previewKey?: PreviewFieldKey }[] = [
  { key: 'title', label: '片名', previewKey: 'title' },
  { key: 'year', label: '年份', previewKey: 'year' },
  { key: 'category', label: '分类', previewKey: 'category' },
  { key: 'area', label: '地区', previewKey: 'area' },
  { key: 'director', label: '导演', previewKey: 'director' },
  { key: 'actors', label: '主演', previewKey: 'actors' },
  { key: 'latestEp', label: '集数', previewKey: 'latestEp' },
  { key: 'doubanId', label: '豆瓣 ID', previewKey: 'doubanId' },
  { key: 'sources', label: '片源' },
];

const PLACEHOLDER_CELL = /^(暂无|未知|内详|不详|其他|其它|无|佚名|群星|n\/a|none|unknown|null|-+|—+|\/+)$/i;

function isMeaningful(val: unknown): boolean {
  if (val == null || val === '') return false;
  if (Array.isArray(val)) return val.length > 0;
  if (typeof val === 'string') return !PLACEHOLDER_CELL.test(val.trim());
  return true;
}

function cell(side: MergeSide, key: keyof MergeSide): string {
  if (key === 'latestEp')
    return side.latestEp
      ? `${side.latestEp}${side.totalEps && side.totalEps > side.latestEp ? ` / ${side.totalEps}` : ''}`
      : '—';
  const v = side[key];
  if (Array.isArray(v)) return v.join('、') || '—';
  if (!isMeaningful(v)) return '—';
  return String(v);
}

const activePreview = computed<MergePreview | null>(() => {
  const item = curMerge.value;
  if (!item) return null;
  return keepSide.value === 'target' ? item.preview : item.previewKeepVideo;
});

const keptSide = computed<MergeSide | null>(() => {
  const item = curMerge.value;
  if (!item) return null;
  return keepSide.value === 'target' ? item.target : item.video;
});

function previewCell(item: MergeCandidateItem, key: keyof MergeSide): string {
  if (key === 'sources') {
    const first = keepSide.value === 'target' ? item.target.sources : item.video.sources;
    const second = keepSide.value === 'target' ? item.video.sources : item.target.sources;
    return [...new Set([...first, ...second])].join('、') || '—';
  }
  const p = keepSide.value === 'target' ? item.preview : item.previewKeepVideo;
  if (key === 'latestEp')
    return p.latestEp ? `${p.latestEp}${p.totalEps && p.totalEps > p.latestEp ? ` / ${p.totalEps}` : ''}` : '—';
  const v = p[key as keyof Omit<MergePreview, 'fields'>];
  return v == null || v === '' ? '—' : String(v);
}

function previewTag(
  item: MergeCandidateItem,
  field: (typeof FIELDS)[number],
): { label: string; tone: 'ok' | 'accent' } | null {
  if (field.key === 'sources') {
    const mergedCount = new Set([...item.target.sources, ...item.video.sources]).size;
    return mergedCount > 1 ? { label: `共 ${mergedCount} 源`, tone: 'ok' } : null;
  }
  if (!field.previewKey) return null;
  const p = keepSide.value === 'target' ? item.preview : item.previewKeepVideo;
  const primary = keepSide.value === 'target' ? item.target : item.video;
  const origin: MergeFieldOrigin = p.fields[field.previewKey];
  if (origin === 'merged') return { label: '融合', tone: 'accent' };
  if (origin === 'video') {
    return !isMeaningful(primary[field.key]) ? { label: '自动补全', tone: 'ok' } : { label: '择优', tone: 'accent' };
  }
  return null;
}

function rowState(item: MergeCandidateItem, key: keyof MergeSide): 'same' | 'complement' | 'conflict' {
  if (key === 'sources') return 'same';
  const a = cell(item.target, key);
  const b = cell(item.video, key);
  if (a === b) return 'same';
  if (a === '—' || b === '—') return 'complement';
  return 'conflict';
}

function sidePosterSrc(side: MergeSide): string | null {
  if (!side.poster) return null;
  const src = withImgWidth(side.poster, 200);
  if (!src || brokenPosters.value.has(src)) return null;
  return src;
}

function markPosterBroken(src: string | null) {
  if (!src) return;
  const next = new Set(brokenPosters.value);
  next.add(src);
  brokenPosters.value = next;
}

function epStatusLabel(side: MergeSide): string {
  if (side.isFinished && side.totalEps && side.totalEps > 1) return `全 ${side.totalEps} 集`;
  if (side.latestEp && side.latestEp > 1)
    return side.isFinished ? `全 ${side.latestEp} 集` : `更新至 ${side.latestEp} 集`;
  if (side.remarks) return side.remarks;
  if (side.latestEp === 1) return '1 集 / 正片';
  return '';
}

function queueSummary(i: MergeCandidateItem): string {
  const parts: string[] = [];
  if (i.target.year || i.video.year) {
    if (i.target.year === i.video.year) parts.push(String(i.target.year));
    else parts.push(`${i.target.year ?? '?'} vs ${i.video.year ?? '?'}`);
  }
  const cat =
    i.target.category === i.video.category
      ? i.target.category
      : [i.target.category, i.video.category].filter(Boolean).join('/');
  if (cat) parts.push(cat);
  if (i.target.latestEp || i.video.latestEp) {
    if (i.target.latestEp === i.video.latestEp) parts.push(`${i.target.latestEp}集`);
    else parts.push(`${i.target.latestEp ?? 0}/${i.video.latestEp ?? 0}集`);
  }
  return parts.join(' · ');
}

const hasLongDesc = computed(() => {
  const item = curMerge.value;
  if (!item) return false;
  return (item.target.description?.length ?? 0) > 84 || (item.video.description?.length ?? 0) > 84;
});

onMounted(() => {
  window.addEventListener('keydown', onMergeKey);
  void loadMerges();
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onMergeKey);
});

defineExpose({
  loadMerges,
  scan,
  restoreSkipped,
  toggleAutoMergeSafe,
  autoMergeSafe,
  scanning,
  savingMergeOpt,
  skippedCount: computed(() => skipped.value.size),
});
</script>

<template>
  <template v-if="active">
    <div v-if="staleItems.length" class="notice warn stale-banner" role="region" aria-label="失效候选项提示">
      <span>检测到 <strong class="mono">{{ staleItems.length }}</strong> 条规则更新后已失效或疑似误报的旧记录，清理后队列更清爽。</span>
      <button type="button" class="btn small" :disabled="scanning" @click="scan">
        {{ scanning ? '清理中…' : '一键清理并扫描' }}
      </button>
    </div>

    <div v-if="!queue.length" class="cinema-card card-b faint">
      {{ merges ? '当前没有待确认的疑似重复影片。' : '加载中…' }}
    </div>

    <div v-else class="merge-grid">
      <!-- 左栏：候选队列 -->
      <section class="cinema-card mq-card" aria-labelledby="mq-h">
        <div class="card-h mq-head">
          <h2 id="mq-h">
            候选队列 <span class="cnt-pill">{{ queue.length }}</span>
          </h2>
          <span v-if="merges && merges.pending > merges.items.length" class="end hint mono">共 {{ merges.pending }} 条</span>
          <span v-else-if="safeItems.length" class="end hint ok-hint mono">{{ safeItems.length }} 条可批量</span>
        </div>

        <!-- 筛选与搜索 -->
        <div class="mq-filters">
          <div class="mq-seg" role="group" aria-label="按置信度筛选">
            <button type="button" class="seg-btn" :class="{ on: mergeFilter === 'all' }" @click="mergeFilter = 'all'">
              全部 <span class="mono">{{ queue.length }}</span>
            </button>
            <button type="button" class="seg-btn" :class="{ on: mergeFilter === 'safe', 'has-ok': safeItems.length > 0 }" @click="mergeFilter = 'safe'">
              可批量 <span class="mono">{{ safeItems.length }}</span>
            </button>
            <button type="button" class="seg-btn" :class="{ on: mergeFilter === 'review' }" @click="mergeFilter = 'review'">
              需核对 <span class="mono">{{ reviewItems.length }}</span>
            </button>
          </div>
          <label class="sr-only" for="mq-q">筛选候选队列</label>
          <input
            id="mq-q"
            v-model="mergeSearch"
            class="input sm mq-search"
            type="search"
            placeholder="筛选片名、分类或原因…"
          />
        </div>

        <!-- 多选快捷栏 -->
        <div class="mq-tools">
          <button
            type="button"
            class="btn small ghost"
            :class="{ 'safe-cta': safeItems.length > 0 && !allSafeSelected }"
            :disabled="!safeItems.length || batchBusy"
            @click="toggleSelectAllSafe"
          >
            {{ allSafeSelected ? '取消安全项' : `全选安全项 (${safeItems.length})` }}
          </button>
          <button
            type="button"
            class="btn small ghost"
            :disabled="!filteredQueue.length || batchBusy"
            @click="toggleSelectVisible"
          >
            {{ allVisibleSelected ? '取消当前' : `全选当前 (${filteredQueue.length})` }}
          </button>
          <button v-if="selectedIds.size" type="button" class="btn small ghost end-btn" :disabled="batchBusy" @click="clearSelection">
            清空
          </button>
        </div>

        <ul v-if="filteredQueue.length" ref="mqListEl" class="mq-list">
          <li
            v-for="i in filteredQueue"
            :key="i.id"
            :data-merge-id="i.id"
            class="mq-item"
            :class="{ on: curMerge?.id === i.id, stale: i.stale }"
          >
            <label class="mq-chk-wrap" @click.stop>
              <input
                type="checkbox"
                class="mq-chk"
                :checked="selectedIds.has(i.id)"
                :aria-label="`勾选 ${i.target.title} 与 ${i.video.title}`"
                @click.stop="toggleSelect(i.id, $event.shiftKey)"
              />
            </label>
            <button type="button" class="mq-row" @click="curMergeId = i.id">
              <div class="mq-body">
                <div class="mq-titles">
                  <span class="mq-t1" :title="i.target.title">{{ i.target.title }}</span>
                  <span v-if="i.video.title !== i.target.title" class="mq-t2" :title="i.video.title">
                    <span class="mq-arrow" aria-hidden="true">↳</span>{{ i.video.title }}
                  </span>
                  <span v-else class="mq-same-tag">同名</span>
                </div>
                <div class="mq-sub">
                  <span v-if="i.stale" class="safe-tag muted">已失效</span>
                  <span v-else-if="i.safe" class="safe-tag ok">可批量</span>
                  <span v-else class="safe-tag warn">需核对</span>
                  <span class="mq-d">{{ queueSummary(i) || i.reasons.join(' · ') }}</span>
                </div>
              </div>
              <span class="score mono" :class="i.stale ? 'muted' : i.safe ? 'high' : 'warn'">
                {{ Math.round(i.score * 100) }}
              </span>
            </button>
          </li>
        </ul>
        <div v-else class="mq-empty faint">
          没有符合当前筛选条件的候选记录
        </div>

        <!-- 底部固定批量栏（勾选时不挤跳列表） -->
        <div v-if="selectedIds.size" class="mq-batch" role="region" aria-label="批量操作">
          <template v-if="batchConfirm === 'merge'">
            <span class="batch-msg">按智能互补规则合并 <strong class="mono">{{ selectedIds.size }}</strong> 条？</span>
            <div class="batch-btns">
              <button type="button" class="btn small primary" :disabled="batchBusy" @click="runBatch('merge')">
                {{ batchBusy ? '合并中…' : '确认合并' }}
              </button>
              <button type="button" class="btn small ghost" :disabled="batchBusy" @click="batchConfirm = null">取消</button>
            </div>
          </template>
          <template v-else-if="batchConfirm === 'reject'">
            <span class="batch-msg">将 <strong class="mono">{{ selectedIds.size }}</strong> 条标为不是同一部？</span>
            <div class="batch-btns">
              <button type="button" class="btn small danger" :disabled="batchBusy" @click="runBatch('reject')">
                {{ batchBusy ? '处理中…' : '确认标记' }}
              </button>
              <button type="button" class="btn small ghost" :disabled="batchBusy" @click="batchConfirm = null">取消</button>
            </div>
          </template>
          <template v-else>
            <button type="button" class="btn small primary batch-main" :disabled="batchBusy" @click="batchConfirm = 'merge'">
              批量智能合并 ({{ selectedIds.size }})
            </button>
            <button type="button" class="btn small ghost btn-reject" :disabled="batchBusy" @click="batchConfirm = 'reject'">
              批量非同一部
            </button>
          </template>
        </div>
      </section>

      <!-- 右栏：双侧视觉身份 + 4 列智能融合预览 -->
      <section v-if="curMerge && activePreview && keptSide" class="cinema-card cmp-card" aria-labelledby="cmp-h">
        <div class="card-h">
          <h2 id="cmp-h">
            相似度
            <span class="score mono" :class="curMerge.stale ? 'muted' : curMerge.safe ? 'high' : 'warn'">
              {{ Math.round(curMerge.score * 100) }}%
            </span>
            <span v-if="curMerge.stale" class="safe-tag muted">已失效</span>
            <span v-else-if="curMerge.safe" class="safe-tag ok">可安全批量合并</span>
            <span v-else class="safe-tag warn">需人工核对</span>
          </h2>
          <div class="end reason-pills">
            <span v-for="r in curMerge.reasons" :key="r" class="badge line">{{ r }}</span>
          </div>
        </div>

        <div v-if="!curMerge.safe && curMerge.cautionReasons.length" class="caution-strip">
          需人工核对：{{ curMerge.cautionReasons.join(' · ') }}
        </div>

        <!-- 双侧视觉身份对比卡（海报 + 备注/集数/TMDB + 切换主条目） -->
        <div class="id-compare">
          <article
            v-for="sideEntry in [
              { role: 'target' as const, label: '已有条目', side: curMerge.target },
              { role: 'video' as const, label: '新采集条目', side: curMerge.video },
            ]"
            :key="sideEntry.role"
            class="id-card"
            :class="{ 'is-primary': keepSide === sideEntry.role }"
          >
            <div class="id-poster">
              <img
                v-if="sidePosterSrc(sideEntry.side)"
                :src="sidePosterSrc(sideEntry.side)!"
                :alt="sideEntry.side.title"
                loading="lazy"
                referrerpolicy="no-referrer"
                @error="markPosterBroken(sidePosterSrc(sideEntry.side))"
              />
              <span v-else class="id-poster-fallback title-serif" aria-hidden="true">{{ sideEntry.side.title.slice(0, 2) }}</span>
            </div>
            <div class="id-info">
              <div class="id-top">
                <span class="id-role">{{ sideEntry.label }}</span>
                <RouterLink :to="`/v/${sideEntry.side.id}`" target="_blank" class="mono link id-num">
                  #{{ sideEntry.side.id }}
                </RouterLink>
                <button
                  type="button"
                  class="keep-pill"
                  :class="{ on: keepSide === sideEntry.role }"
                  :aria-pressed="keepSide === sideEntry.role"
                  @click="keepSide = sideEntry.role"
                >
                  {{ keepSide === sideEntry.role ? '当前主条目' : '设为主条目' }}
                </button>
              </div>
              <div class="id-title" :title="sideEntry.side.title">{{ sideEntry.side.title }}</div>
              <div class="id-facts">
                <span v-if="sideEntry.side.year" class="mono">{{ sideEntry.side.year }}</span>
                <span v-if="sideEntry.side.category">{{ sideEntry.side.category }}</span>
                <span v-if="sideEntry.side.area">{{ sideEntry.side.area }}</span>
                <span v-if="epStatusLabel(sideEntry.side)" class="mono">{{ epStatusLabel(sideEntry.side) }}</span>
                <span v-if="sideEntry.side.tmdb" class="meta-chip ok">
                  TMDB{{ formatRating(sideEntry.side.rating) ? ` ${formatRating(sideEntry.side.rating)}` : '' }}
                </span>
              </div>
              <div class="id-src faint" :title="sideEntry.side.sources.join('、')">
                片源：{{ sideEntry.side.sources.join('、') || '—' }}
              </div>
            </div>
          </article>
        </div>

        <!-- 简介对比（任一侧有简介时展示，默认 2 行可展开） -->
        <div v-if="curMerge.target.description || curMerge.video.description" class="desc-strip">
          <div class="desc-grid" :class="{ expanded: descExpanded }">
            <div class="desc-col">
              <span class="desc-k">已有简介</span>
              <p class="desc-p">{{ curMerge.target.description || '—' }}</p>
            </div>
            <div class="desc-col">
              <span class="desc-k">新采集简介</span>
              <p class="desc-p">{{ curMerge.video.description || '—' }}</p>
            </div>
          </div>
          <button v-if="hasLongDesc" type="button" class="desc-toggle" @click="descExpanded = !descExpanded">
            {{ descExpanded ? '收起简介' : '展开完整简介' }}
          </button>
        </div>

        <!-- 4 列字段对比与智能合并实时预览 -->
        <div class="table-wrap">
          <table class="table cmp">
            <thead>
              <tr>
                <th scope="col"><span class="sr-only">字段</span></th>
                <th scope="col" :class="{ 'th-primary': keepSide === 'target' }">
                  已有 <span class="mono">#{{ curMerge.target.id }}</span>
                  <span v-if="keepSide === 'target'" class="th-badge">主</span>
                </th>
                <th scope="col" :class="{ 'th-primary': keepSide === 'video' }">
                  新采集 <span class="mono">#{{ curMerge.video.id }}</span>
                  <span v-if="keepSide === 'video'" class="th-badge">主</span>
                </th>
                <th scope="col" class="c-preview">
                  智能合并后 <span class="mono faint">#{{ keptSide.id }}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="f in FIELDS" :key="f.key" :class="`st-${rowState(curMerge, f.key)}`">
                <th scope="row">{{ f.label }}</th>
                <td :class="{ 'td-muted': cell(curMerge.target, f.key) === '—' }">{{ cell(curMerge.target, f.key) }}</td>
                <td :class="{ 'td-muted': cell(curMerge.video, f.key) === '—' }">{{ cell(curMerge.video, f.key) }}</td>
                <td class="preview-td">
                  <div class="pv-cell">
                    <span class="pv-val">{{ previewCell(curMerge, f.key) }}</span>
                    <span v-if="previewTag(curMerge, f)" class="pv-tag" :class="previewTag(curMerge, f)!.tone">
                      {{ previewTag(curMerge, f)!.label }}
                    </span>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="cmp-foot">
          <div class="foot-meta faint">
            <span class="legend-item"><i class="sw warn" aria-hidden="true"></i>双方冲突</span>
            <span class="legend-item"><i class="sw ok" aria-hidden="true"></i>自动补全</span>
            <span class="kbd-hint"><kbd>↑</kbd><kbd>↓</kbd> 切项 · <kbd>Space</kbd> 勾选</span>
          </div>
          <div class="c-acts">
            <button type="button" class="btn small ghost" @click="skip(curMerge)">跳过 <kbd>J</kbd></button>
            <button type="button" class="btn small ghost btn-reject" :disabled="busy || batchBusy" @click="resolve(curMerge, 'reject')">
              不是同一部 <kbd>N</kbd>
            </button>
            <button
              type="button"
              class="btn small"
              :disabled="busy || batchBusy"
              @click="keepSide = keepSide === 'target' ? 'video' : 'target'"
            >
              切换主侧 <kbd>S</kbd>
            </button>
            <button type="button" class="btn small primary" :disabled="busy || batchBusy" @click="resolve(curMerge, 'merge', keepSide)">
              智能合并到 #{{ keptSide.id }} <kbd>M</kbd>
            </button>
          </div>
        </div>
      </section>
    </div>
  </template>
</template>

<style scoped>
.stale-banner { justify-content: space-between; }

/* ---------- 待确认合并双栏工作台 ---------- */
.merge-grid {
  display: grid;
  grid-template-columns: 376px minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}
@media (max-width: 1120px) {
  .merge-grid { grid-template-columns: 1fr; }
}

.mq-card {
  display: flex;
  flex-direction: column;
  height: clamp(540px, calc(100vh - 220px), 840px);
}
@media (max-width: 1120px) {
  .mq-card { height: auto; max-height: 460px; }
}
.ok-hint { color: var(--ok-text); }

.mq-filters {
  display: grid;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--line-soft);
}
.mq-seg {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  padding: 3px;
  border-radius: var(--r-sm);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
}
.seg-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.seg-btn:hover { color: var(--text); }
.seg-btn.on { background: var(--surface-2); color: var(--text); }
.seg-btn.has-ok span { color: var(--ok-text); }
.mq-search { width: 100%; }

.mq-tools {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--line-soft);
}
.mq-tools .end-btn { margin-left: auto; }
.safe-cta { color: var(--ok-text); border-color: rgb(71 201 134 / 0.28); }

.mq-list {
  list-style: none;
  margin: 0;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}
.mq-empty {
  padding: 36px 16px;
  text-align: center;
  font-size: 13px;
  flex: 1;
}
.mq-item {
  display: flex;
  align-items: stretch;
  border-radius: var(--r-sm);
  transition: background-color var(--t-fast) var(--ease);
}
.mq-item:hover { background: var(--surface-2); }
.mq-item.on { background: var(--surface-2); box-shadow: inset 3px 0 0 var(--accent-text); }
.mq-item.stale { opacity: 0.62; }
.mq-chk-wrap {
  flex: none;
  display: grid;
  place-items: center;
  width: 34px;
  cursor: pointer;
}
.mq-chk { width: 15px; height: 15px; accent-color: var(--accent); cursor: pointer; }
.mq-row {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px 8px 2px;
  border: 0;
  background: none;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.mq-body { flex: 1; min-width: 0; display: grid; gap: 4px; }
.mq-titles { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.mq-t1 {
  font-weight: 500;
  font-size: 13.5px;
  line-height: 1.35;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mq-t2 {
  font-size: 12.5px;
  line-height: 1.35;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mq-arrow { color: var(--text-3); margin-right: 4px; }
.mq-same-tag {
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.25;
}
.mq-sub { display: flex; align-items: center; gap: 6px; min-width: 0; }
.mq-d { font-size: 11.5px; color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }

.mq-batch {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 12px;
  background: var(--surface-2);
  border-top: 1px solid var(--accent-border);
}
.batch-main { flex: 1; }
.batch-msg { font-size: 12.5px; color: var(--text); }
.batch-btns { display: flex; align-items: center; gap: 6px; margin-left: auto; }

.safe-tag {
  flex: none;
  padding: 0 6px;
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 18px;
}
.safe-tag.ok { background: var(--ok-soft); color: var(--ok-text); }
.safe-tag.warn { background: var(--warn-soft); color: var(--warn); }
.safe-tag.muted { background: var(--surface-3); color: var(--text-3); }

.score {
  flex: none;
  min-width: 36px;
  padding: 2px 6px;
  border-radius: 6px;
  text-align: center;
  font-weight: 700;
  font-size: 12px;
  line-height: 1.4;
}
.score.high { background: var(--tint-ok); color: var(--ok-text); }
.score.warn { background: var(--tint-warn); color: var(--warn); }
.score.muted { background: var(--surface-3); color: var(--text-3); }

/* ---------- 右侧视觉身份与对比工作区 ---------- */
.reason-pills { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
.caution-strip {
  padding: 9px 20px;
  font-size: 12.5px;
  color: var(--warn);
  background: rgb(234 185 73 / 0.08);
  border-bottom: 1px solid rgb(234 185 73 / 0.22);
}

.id-compare {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  padding: 12px 18px;
  border-bottom: 1px solid var(--line-soft);
  background: var(--surface-0);
}
@media (max-width: 780px) {
  .id-compare { grid-template-columns: 1fr; padding: 12px 16px; }
}
.id-card {
  display: flex;
  gap: 10px;
  padding: 10px;
  border-radius: var(--radius);
  background: var(--surface);
  border: 1px solid var(--line-soft);
  min-width: 0;
  transition: border-color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease);
}
.id-card.is-primary {
  border-color: var(--accent-border);
  background: linear-gradient(135deg, rgb(var(--accent-rgb) / 0.06), transparent 60%), var(--surface);
}
.id-poster {
  flex: none;
  width: 50px;
  height: 75px;
  border-radius: 6px;
  overflow: hidden;
  background: var(--surface-2);
  border: 1px solid var(--line-soft);
}
.id-poster img { width: 100%; height: 100%; object-fit: cover; }
.id-poster-fallback {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  font-size: 18px;
  color: var(--text-3);
}
.id-info { flex: 1; min-width: 0; display: grid; gap: 5px; align-content: start; }
.id-top { display: flex; align-items: center; gap: 6px; min-width: 0; }
.id-role { font-size: 11.5px; color: var(--text-3); white-space: nowrap; }
.id-num { font-size: 12px; }
.keep-pill {
  margin-left: auto;
  flex: none;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: transparent;
  color: var(--text-2);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.45;
  cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.keep-pill:hover { border-color: var(--line-strong); color: var(--text); }
.keep-pill.on {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent-text);
  font-weight: 600;
}
.id-title {
  font-size: 14.5px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.id-facts {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  font-size: 12px;
  color: var(--text-2);
}
.meta-chip {
  padding: 0 5px;
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 17px;
  font-family: var(--mono);
}
.meta-chip.ok { background: var(--ok-soft); color: var(--ok-text); }
.id-src {
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.desc-strip {
  padding: 10px 20px 12px;
  border-bottom: 1px solid var(--line-soft);
  background: rgb(var(--ink-rgb) / 0.015);
}
.desc-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
@media (max-width: 780px) {
  .desc-strip { padding: 10px 16px; }
  .desc-grid { grid-template-columns: 1fr; gap: 8px; }
}
.desc-col { min-width: 0; display: grid; gap: 3px; }
.desc-k { font-size: 11px; color: var(--text-3); }
.desc-p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-2);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.desc-grid.expanded .desc-p { display: block; -webkit-line-clamp: unset; }
.desc-toggle {
  margin-top: 6px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent-text);
  font-size: 12px;
  cursor: pointer;
}
.desc-toggle:hover { color: var(--accent-text-hover); }

/* ---------- 4 列智能融合对比表 ---------- */
.cmp th, .cmp td { padding-top: 8px; padding-bottom: 8px; font-size: 13.5px; line-height: 1.45; }
.cmp th[scope='row'] { width: 76px; font-weight: 400; color: var(--text-3); padding-left: 20px; white-space: nowrap; }
.cmp td { width: 29%; vertical-align: top; font-variant-numeric: tabular-nums; }
.cmp td.td-muted { color: var(--text-3); }
.cmp th.th-primary { color: var(--text); }
.th-badge {
  display: inline-block;
  margin-left: 5px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--accent-soft);
  color: var(--accent-text);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 17px;
  vertical-align: middle;
}
.cmp th.c-preview, .cmp td.preview-td {
  width: 33%;
  background: rgb(var(--accent-rgb) / 0.035);
  border-left: 1px solid var(--line-soft);
  padding-right: 18px;
}
.cmp tr.st-conflict td { color: var(--warn); background: rgb(234 185 73 / 0.055); }
.cmp tr.st-conflict td.preview-td { color: var(--text); background: rgb(var(--accent-rgb) / 0.085); }
.cmp tr.st-complement td.preview-td { background: rgb(71 201 134 / 0.06); }

.pv-cell {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 6px;
}
.pv-val { word-break: break-word; }
.pv-tag {
  flex: none;
  display: inline-flex;
  align-items: center;
  padding: 0 6px;
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 18px;
  white-space: nowrap;
}
.pv-tag.ok { background: var(--ok-soft); color: var(--ok-text); }
.pv-tag.accent { background: var(--accent-soft); color: var(--accent-text); }

.cmp-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 14px 20px;
  border-top: 1px solid var(--line-soft);
}
.foot-meta { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; font-size: 12px; }
.legend-item { display: inline-flex; align-items: center; gap: 5px; }
.sw { width: 9px; height: 9px; border-radius: 2px; }
.sw.warn { background: var(--warn); }
.sw.ok { background: var(--ok); }
.kbd-hint { display: inline-flex; align-items: center; gap: 4px; }

.btn-reject { color: var(--bad-text); border-color: rgb(240 110 110 / 0.25); }
.btn-reject:hover:not(:disabled) {
  background: var(--bad-soft);
  border-color: rgb(240 110 110 / 0.45);
  color: var(--bad-text);
}

@media (max-width: 640px) {
  .cmp-foot { padding: 12px 16px; }
  .cmp-foot kbd, .kbd-hint { display: none; }
  .cmp th, .cmp td { font-size: 12.5px; padding: 7px 8px; }
  .cmp th[scope='row'] { width: 54px; padding-left: 12px; }
  .cmp th.c-preview, .cmp td.preview-td { padding-right: 12px; }
}
</style>
