<script setup lang="ts">
import type { Category, SourceCategory } from '@vodhub/shared';
import { computed, ref, watch } from 'vue';
import { api } from '../../api.ts';
import AdminSheet from './AdminSheet.vue';

const props = defineProps<{
  sourceId: number | null;
  sourceName: string;
  siteCategories: Category[];
}>();

const emit = defineEmits<{
  close: [];
  saved: [];
  flash: [msg: string];
}>();

type CatFilter = 'all' | 'bound' | 'skip';
type PendingConfirm = null | 'close' | 'reload' | 'purge';

interface CatGroup {
  key: number;
  parent: SourceCategory | null;
  children: SourceCategory[];
}

const ready = ref(false);
const catRows = ref<SourceCategory[]>([]);
const catSaving = ref(false);
const catOrig = ref(new Map<number, number | null>());
const catQuery = ref('');
const catFilter = ref<CatFilter>('all');
const pendingConfirm = ref<PendingConfirm>(null);
const purgeTargets = ref<SourceCategory[]>([]);
let loadSeq = 0;

function setCatRows(rows: SourceCategory[]) {
  catRows.value = rows;
  catOrig.value = new Map(rows.map((r) => [r.remoteTypeId, r.categoryId]));
}

watch(
  () => props.sourceId,
  async (id) => {
    const seq = ++loadSeq;
    ready.value = false;
    pendingConfirm.value = null;
    purgeTargets.value = [];
    if (id == null) return;
    catQuery.value = '';
    catFilter.value = 'all';
    try {
      const rows = await api.admin.categories(id);
      if (seq !== loadSeq) return;
      setCatRows(rows);
      ready.value = true;
    } catch (e) {
      if (seq !== loadSeq) return;
      emit('flash', (e as Error).message);
      emit('close');
    }
  },
  { immediate: true },
);

const catDirty = (r: SourceCategory) => catOrig.value.get(r.remoteTypeId) !== r.categoryId;
const catChanged = computed(() => catRows.value.filter(catDirty).length);
const catBound = computed(() => catRows.value.filter((r) => r.categoryId != null).length);
const catFilters = computed(() => [
  { key: 'all' as const, label: '全部', count: catRows.value.length },
  { key: 'bound' as const, label: '已绑定', count: catBound.value },
  { key: 'skip' as const, label: '不采集', count: catRows.value.length - catBound.value },
]);

function catMatch(r: SourceCategory) {
  if (catFilter.value === 'bound' && r.categoryId == null) return false;
  if (catFilter.value === 'skip' && r.categoryId != null) return false;
  const q = catQuery.value.trim().toLowerCase().replace(/^#/, '');
  return !q || r.remoteName.toLowerCase().includes(q) || String(r.remoteTypeId) === q;
}

const catGroups = computed<CatGroup[]>(() => {
  const byId = new Map(catRows.value.map((r) => [r.remoteTypeId, r]));
  const rootOf = (r: SourceCategory) => {
    let cur = r;
    for (let i = 0; i < 8 && cur.remoteParentId && byId.has(cur.remoteParentId); i++)
      cur = byId.get(cur.remoteParentId)!;
    return cur;
  };
  const groups = new Map<number, CatGroup>();
  const orphans: SourceCategory[] = [];
  for (const r of catRows.value) {
    if (!r.remoteParentId) groups.set(r.remoteTypeId, { key: r.remoteTypeId, parent: r, children: [] });
  }
  for (const r of catRows.value) {
    if (!r.remoteParentId) continue;
    const g = groups.get(rootOf(r).remoteTypeId);
    if (g) g.children.push(r);
    else orphans.push(r);
  }
  const list = [...groups.values()];
  if (orphans.length) list.push({ key: -1, parent: null, children: orphans });
  return list;
});

const visibleCatGroups = computed(() =>
  catGroups.value
    .map((g) => ({ ...g, visible: g.children.filter(catMatch) }))
    .filter((g) => g.visible.length || (g.parent && catMatch(g.parent))),
);

function bulkSetCategory(rows: SourceCategory[], e: Event) {
  const el = e.target as HTMLSelectElement;
  if (el.value === '') return;
  const id = el.value === 'skip' ? null : Number(el.value);
  for (const r of rows) r.categoryId = id;
  el.value = '';
}

function requestClose() {
  if (pendingConfirm.value === 'purge') {
    finishWithoutPurge();
    return;
  }
  if (catChanged.value) {
    pendingConfirm.value = 'close';
    return;
  }
  forceClose();
}

function forceClose() {
  pendingConfirm.value = null;
  purgeTargets.value = [];
  ready.value = false;
  emit('close');
}

async function requestReload() {
  if (props.sourceId == null) return;
  if (catChanged.value) {
    pendingConfirm.value = 'reload';
    return;
  }
  await doReload();
}

async function doReload() {
  if (props.sourceId == null) return;
  pendingConfirm.value = null;
  try {
    await api.admin.refreshCategories(props.sourceId);
    setCatRows(await api.admin.categories(props.sourceId));
    emit('flash', '已重新拉取源分类');
  } catch (e) {
    emit('flash', (e as Error).message);
  }
}

async function saveCategories() {
  if (props.sourceId == null) return;
  const id = props.sourceId;
  catSaving.value = true;
  pendingConfirm.value = null;
  try {
    await api.admin.saveCategories(
      id,
      catRows.value.map((r) => ({ remoteTypeId: r.remoteTypeId, categoryId: r.categoryId })),
    );
    const leftover = catRows.value.filter((r) => r.categoryId == null && r.collected > 0);
    setCatRows(catRows.value);
    if (leftover.length) {
      purgeTargets.value = leftover;
      pendingConfirm.value = 'purge';
      return;
    }
    emit('flash', '分类绑定已保存，下次采集生效');
    emit('saved');
    forceClose();
  } catch (e) {
    emit('flash', (e as Error).message);
  } finally {
    catSaving.value = false;
  }
}

function finishWithoutPurge() {
  emit('flash', '分类绑定已保存（已采集的旧条目保留）');
  emit('saved');
  forceClose();
}

async function confirmPurge() {
  if (props.sourceId == null || !purgeTargets.value.length) return;
  catSaving.value = true;
  try {
    const r = await api.admin.purgeCategories(
      props.sourceId,
      purgeTargets.value.map((x) => x.remoteTypeId),
    );
    emit(
      'flash',
      `分类绑定已保存；移除了 ${r.entries} 条已采集条目，删除 ${r.videosDeleted} 部影片` +
        (r.videosKept ? `，${r.videosKept} 部其他源也有，仅去掉此源线路` : ''),
    );
    emit('saved');
    forceClose();
  } catch (e) {
    emit('flash', (e as Error).message);
  } finally {
    catSaving.value = false;
  }
}
</script>

<template>
  <AdminSheet
    :open="sourceId !== null && ready"
    :title="`${sourceName} · 分类绑定`"
    subtitle="只有绑定了本站分类的源分类才会被采集，已按名称自动猜测并屏蔽伦理福利类"
    :width="920"
    @close="requestClose"
  >
    <div class="cat-tools">
      <input v-model="catQuery" class="input sm cat-search" type="search" placeholder="搜索分类名或编号" aria-label="搜索分类" />
      <div class="cat-filters" role="group" aria-label="按绑定状态筛选">
        <button
          v-for="f in catFilters"
          :key="f.key"
          type="button"
          class="chip"
          :class="{ on: catFilter === f.key }"
          :aria-pressed="catFilter === f.key"
          @click="catFilter = f.key"
        >
          {{ f.label }} <span class="mono cnt">{{ f.count }}</span>
        </button>
      </div>
      <button type="button" class="btn small ghost reload-btn" @click="requestReload">重新拉取分类</button>
    </div>

    <div class="cat-list">
      <section v-for="g in visibleCatGroups" :key="g.key" class="cat-group">
        <label v-if="g.parent" class="cat-parent" :class="{ skip: g.parent.categoryId == null, dirty: catDirty(g.parent) }">
          <span class="cat-name">
            <strong>{{ g.parent.remoteName }}</strong>
            <span class="faint mono">#{{ g.parent.remoteTypeId }}</span>
            <span v-if="g.parent.collected" class="collected mono" :class="{ warn: g.parent.categoryId == null }">
              已采 {{ g.parent.collected }}
            </span>
          </span>
          <select v-model="g.parent.categoryId" class="input sm">
            <option :value="null">不采集</option>
            <option v-for="c in siteCategories" :key="c.id" :value="c.id">{{ c.name }}</option>
          </select>
        </label>
        <div v-else class="cat-parent"><strong>其他</strong><span class="faint">父分类不在列表里</span></div>

        <template v-if="g.visible.length">
          <div class="cat-sub">
            <span class="faint">{{ g.visible.length }} 个子类</span>
            <select class="input sm bulk" :aria-label="`把这 ${g.visible.length} 个子类全部设为`" @change="bulkSetCategory(g.visible, $event)">
              <option value="">全部设为…</option>
              <option value="skip">不采集</option>
              <option v-for="c in siteCategories" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
          </div>
          <div class="cat-grid">
            <label v-for="r in g.visible" :key="r.remoteTypeId" class="cat-cell" :class="{ skip: r.categoryId == null, dirty: catDirty(r) }">
              <span class="cat-name">
                <span class="nm">{{ r.remoteName }}</span>
                <span class="faint mono">#{{ r.remoteTypeId }}</span>
                <span v-if="r.collected" class="collected mono" :class="{ warn: r.categoryId == null }">已采 {{ r.collected }}</span>
              </span>
              <select v-model="r.categoryId" class="input sm">
                <option :value="null">不采集</option>
                <option v-for="c in siteCategories" :key="c.id" :value="c.id">{{ c.name }}</option>
              </select>
            </label>
          </div>
        </template>
      </section>
      <p v-if="!catRows.length" class="faint">还没有拉取到分类，点击「重新拉取分类」。</p>
      <p v-else-if="!visibleCatGroups.length" class="faint">没有符合条件的分类。</p>
    </div>

    <template v-if="pendingConfirm" #banner>
      <div v-if="pendingConfirm === 'close'" class="inline-confirm warn" role="alert">
        <span class="ic-text">有 {{ catChanged }} 处改动尚未保存，确定放弃并关闭吗？</span>
        <div class="ic-acts">
          <button type="button" class="btn small ghost" @click="pendingConfirm = null">继续编辑</button>
          <button type="button" class="btn small danger" @click="forceClose">放弃改动</button>
        </div>
      </div>
      <div v-else-if="pendingConfirm === 'reload'" class="inline-confirm warn" role="alert">
        <span class="ic-text">重新拉取会覆盖当前未保存的 {{ catChanged }} 处改动，继续吗？</span>
        <div class="ic-acts">
          <button type="button" class="btn small ghost" @click="pendingConfirm = null">取消</button>
          <button type="button" class="btn small primary" @click="doReload">确认重新拉取</button>
        </div>
      </div>
      <div v-else-if="pendingConfirm === 'purge'" class="inline-confirm" role="alert">
        <span class="ic-text">
          绑定已保存！以下设为「不采集」的分类仍有已采条目（{{ purgeTargets.map((r) => `${r.remoteName} ${r.collected} 条`).join('、') }}），是否一并清理？只来自此源的影片会整部删除且不可撤销。
        </span>
        <div class="ic-acts">
          <button type="button" class="btn small ghost" :disabled="catSaving" @click="finishWithoutPurge">保留旧条目</button>
          <button type="button" class="btn small danger" :disabled="catSaving" @click="confirmPurge">
            {{ catSaving ? '清理中…' : '一并移除' }}
          </button>
        </div>
      </div>
    </template>

    <template #footer>
      <span class="faint" style="font-size: 13px">
        已绑定 <b class="mono" style="color: var(--text)">{{ catBound }}</b> / {{ catRows.length }}
        <template v-if="catChanged"> · <span style="color: var(--accent)">改动 {{ catChanged }} 处</span></template>
      </span>
      <div class="row">
        <button type="button" class="btn small ghost" @click="requestClose">取消</button>
        <button type="button" class="btn small primary" :disabled="catSaving" @click="saveCategories">
          {{ catSaving ? '保存中…' : '保存' }}
        </button>
      </div>
    </template>
  </AdminSheet>
</template>

<style scoped>
.cat-tools { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.cat-search { flex: 0 1 220px; }
.cat-filters { display: flex; gap: 4px; flex-wrap: wrap; }
.cat-filters .chip { font-size: 13px; gap: 5px; }
.cnt { font-size: 12px; opacity: 0.78; }
.reload-btn { margin-left: auto; }
.cat-list { display: grid; gap: 16px; }
.cat-group { display: grid; gap: 8px; }
.cat-parent {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 136px;
  align-items: center;
  gap: 12px;
  padding: 8px 10px 8px 12px;
  border-radius: var(--r-sm);
  background: var(--surface-2);
  font-size: 14.5px;
}
div.cat-parent { display: flex; gap: 10px; }
.cat-sub { display: flex; align-items: center; justify-content: space-between; font-size: 12px; padding: 0 2px; }
.cat-sub .bulk { width: auto; min-height: 28px; font-size: 12px; color: var(--text-2); background-color: transparent; }
.cat-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 6px; }
.cat-cell {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 96px;
  align-items: center;
  gap: 8px;
  padding: 5px 5px 5px 12px;
  border-radius: var(--r-sm);
  border: 1px solid var(--line);
  font-size: 13.5px;
}
.cat-cell:hover { border-color: var(--line-strong); }
.cat-name { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; min-width: 0; }
.cat-name .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cat-name .mono { font-size: 11px; }
.collected { font-size: 11px; color: var(--text-3); }
.collected.warn { color: var(--warn); }
.skip .cat-name strong, .skip .cat-name .nm, .skip select { color: var(--text-3); }
.cat-cell.skip { border-style: dashed; }
.dirty { box-shadow: inset 3px 0 0 var(--accent-text); }
@media (max-width: 640px) {
  .cat-search { flex: 1 1 100%; }
  .reload-btn { margin-left: 0; }
}
</style>
