<script setup lang="ts">
import type { Category, SourceCategory } from '@vodhub/shared';
import { computed, ref, watch } from 'vue';
import { api } from '../../api.ts';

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

interface CatGroup {
  key: number;
  /** 顶级分类；源里父分类缺失的子类归到 parent 为 null 的“其他”组 */
  parent: SourceCategory | null;
  children: SourceCategory[];
}

const ready = ref(false);
const catRows = ref<SourceCategory[]>([]);
const catSaving = ref(false);
/** 打开或重新拉取时的绑定，用来标出改动过的行 */
const catOrig = ref(new Map<number, number | null>());
const catQuery = ref('');
const catFilter = ref<CatFilter>('all');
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

/** 按顶级分类分组：源返回的列表是先列所有顶级再列子类，平铺显示时子类看起来像挂在最后一个顶级下面 */
const catGroups = computed<CatGroup[]>(() => {
  const byId = new Map(catRows.value.map((r) => [r.remoteTypeId, r]));
  const rootOf = (r: SourceCategory) => {
    let cur = r;
    for (let i = 0; i < 8 && cur.remoteParentId && byId.has(cur.remoteParentId); i++) cur = byId.get(cur.remoteParentId)!;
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

/** Esc 关弹窗；但下拉列表展开时这一下只用来收起列表 */
function onCatEsc(e: KeyboardEvent) {
  const t = e.target as Element;
  const sel = t.closest?.('select');
  if (sel) {
    // 可定制下拉框展开时焦点落在列表里的 option 上
    if (t !== sel) return;
    try {
      if (sel.matches(':open')) return;
    } catch {
      return; // 不认识 :open 的浏览器判断不了列表开没开，焦点在下拉框上时就不关弹窗
    }
  }
  closeCategories();
}

function closeCategories() {
  if (catChanged.value && !confirm(`有 ${catChanged.value} 处改动还没保存，确定放弃吗？`)) return;
  ready.value = false;
  emit('close');
}

async function reloadRemoteCategories() {
  if (props.sourceId == null) return;
  if (catChanged.value && !confirm('重新拉取会丢掉还没保存的改动，继续吗？')) return;
  try {
    await api.admin.refreshCategories(props.sourceId);
    setCatRows(await api.admin.categories(props.sourceId));
  } catch (e) {
    emit('flash', (e as Error).message);
  }
}

function confirmPurge(rows: SourceCategory[]) {
  const list = rows.map((r) => `· ${r.remoteName}：${r.collected} 条`).join('\n');
  return confirm(
    `这些分类设为“不采集”，但之前采到的条目还在片库里：\n${list}\n\n` +
      '要一并移除吗？只来自这个源的影片会整部删除（观看记录、收藏也会删除）；其他源也有的影片只去掉这个源的线路。此操作不能撤销。\n\n' +
      '选“取消”只保存绑定，已有的条目保留。',
  );
}

async function saveCategories() {
  if (props.sourceId == null) return;
  const id = props.sourceId;
  catSaving.value = true;
  try {
    await api.admin.saveCategories(
      id,
      catRows.value.map((r) => ({ remoteTypeId: r.remoteTypeId, categoryId: r.categoryId })),
    );
    // 设为“不采集”但之前已经采到条目的分类：问要不要一并移除，不然它们会一直留在片库里
    const leftover = catRows.value.filter((r) => r.categoryId == null && r.collected > 0);
    ready.value = false;
    emit('close');
    if (leftover.length && confirmPurge(leftover)) {
      const r = await api.admin.purgeCategories(id, leftover.map((x) => x.remoteTypeId));
      emit(
        'flash',
        `分类绑定已保存；移除了 ${r.entries} 条已采集的条目，删除 ${r.videosDeleted} 部影片` +
          (r.videosKept ? `，${r.videosKept} 部其他源也有，只去掉了这个源的线路` : ''),
      );
    } else {
      emit('flash', '分类绑定已保存，下次采集生效');
    }
    emit('saved');
  } catch (e) {
    emit('flash', (e as Error).message);
  } finally {
    catSaving.value = false;
  }
}
</script>

<template>
  <div v-if="sourceId !== null && ready" class="modal" @click.self="closeCategories" @keydown.esc="onCatEsc">
    <div class="dialog card cat-dialog" role="dialog" aria-labelledby="cat-title">
      <header class="cat-head">
        <div class="row between">
          <h2 id="cat-title" class="title-serif">{{ sourceName }} · 分类绑定</h2>
          <button type="button" class="btn small ghost" @click="reloadRemoteCategories">重新拉取分类</button>
        </div>
        <p class="faint">只有绑定了本站分类的源分类才会被采集。已按名称自动猜测，伦理、福利类默认不采集。改成不采集后，之前采到的条目保存时可以一并移除。</p>
        <div v-if="catRows.length" class="cat-tools">
          <input v-model="catQuery" class="input sm cat-search" type="search" placeholder="搜索分类名或编号" aria-label="搜索分类" />
          <div class="row cat-filters" role="group" aria-label="按绑定状态筛选">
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
        </div>
      </header>

      <div class="cat-body">
        <section v-for="g in visibleCatGroups" :key="g.key" class="cat-group">
          <label v-if="g.parent" class="cat-parent" :class="{ skip: g.parent.categoryId == null, dirty: catDirty(g.parent) }">
            <span class="cat-name">
              <strong>{{ g.parent.remoteName }}</strong>
              <span class="faint mono">#{{ g.parent.remoteTypeId }}</span>
              <span
                v-if="g.parent.collected"
                class="collected mono"
                :class="{ warn: g.parent.categoryId == null }"
                :title="g.parent.categoryId == null ? '已设为不采集，保存时可以一并移除' : undefined"
              >已采集 {{ g.parent.collected }}</span>
            </span>
            <select v-model="g.parent.categoryId" class="input sm">
              <option :value="null">不采集</option>
              <option v-for="c in siteCategories" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
          </label>
          <div v-else class="cat-parent"><strong>其他</strong><span class="faint">父分类不在列表里</span></div>

          <template v-if="g.visible.length">
            <div class="cat-sub row between">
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
                  <span
                    v-if="r.collected"
                    class="collected mono"
                    :class="{ warn: r.categoryId == null }"
                    :title="r.categoryId == null ? '已设为不采集，保存时可以一并移除' : undefined"
                  >已采集 {{ r.collected }}</span>
                </span>
                <select v-model="r.categoryId" class="input sm">
                  <option :value="null">不采集</option>
                  <option v-for="c in siteCategories" :key="c.id" :value="c.id">{{ c.name }}</option>
                </select>
              </label>
            </div>
          </template>
        </section>
        <p v-if="!catRows.length" class="faint">还没有拉取到分类，点击右上角“重新拉取分类”。</p>
        <p v-else-if="!visibleCatGroups.length" class="faint">没有符合条件的分类。</p>
      </div>

      <footer class="cat-foot">
        <span class="faint">
          已绑定 <b class="mono">{{ catBound }}</b> / {{ catRows.length }}
          <template v-if="catChanged"> · <span class="changed">改动 {{ catChanged }} 处</span></template>
        </span>
        <div class="row">
          <button type="button" class="btn ghost" @click="closeCategories">取消</button>
          <button type="button" class="btn primary" :disabled="catSaving" @click="saveCategories">保存</button>
        </div>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.cnt { font-size: 12px; color: var(--text-3); }
.modal { position: fixed; inset: 0; z-index: 40; background: rgb(0 0 0 / 0.65); backdrop-filter: blur(6px); display: grid; place-items: center; padding: 20px; }
.dialog { width: min(520px, 100%); max-height: calc(100vh - 40px); overflow: auto; padding: 24px; display: grid; gap: 14px; border-radius: var(--r-lg); box-shadow: var(--shadow-lg), var(--rim); }
.dialog h2 { margin: 0; font-size: 20px; }
.dialog p { margin: 0; font-size: 13px; }
.between { justify-content: space-between; }

/* 分类绑定：头尾固定，只有中间滚动；子类按顶级分类分组、多列排 */
.cat-dialog { width: min(1000px, 100%); display: flex; flex-direction: column; gap: 0; padding: 0; overflow: hidden; }
.cat-head { display: grid; gap: 10px; padding: 20px 24px 14px; border-bottom: 1px solid var(--line); }
.cat-tools { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.cat-search { flex: 0 1 240px; }
.cat-filters { gap: 4px; }
.cat-filters .chip { font-size: 13px; gap: 6px; }
.cat-body { flex: 1; min-height: 0; overflow: auto; padding: 16px 24px 20px; display: grid; gap: 18px; align-content: start; }
.cat-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 24px; border-top: 1px solid var(--line); background: var(--surface); font-size: 13px; }
.cat-foot b { color: var(--text); font-weight: 600; }
.cat-foot .changed { color: var(--accent); }
.cat-group { display: grid; gap: 8px; }
.cat-parent { display: grid; grid-template-columns: minmax(0, 1fr) 140px; align-items: center; gap: 12px; padding: 8px 8px 8px 12px; border-radius: 8px; background: var(--surface-2); font-size: 15px; }
div.cat-parent { display: flex; gap: 10px; }
div.cat-parent .faint { font-size: 12px; }
.cat-sub { padding: 0 2px; font-size: 12px; gap: 8px; }
.cat-sub .bulk { width: auto; min-height: 28px; font-size: 12px; color: var(--text-2); background-color: transparent; }
.cat-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 6px; }
.cat-cell { display: grid; grid-template-columns: minmax(0, 1fr) 96px; align-items: center; gap: 8px; padding: 4px 4px 4px 12px; border-radius: 8px; border: 1px solid var(--line); font-size: 14px; }
.cat-cell:hover { border-color: var(--text-3); }
.cat-name { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; min-width: 0; }
.cat-name .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cat-name .mono { font-size: 11px; }
.collected { font-size: 11px; color: var(--text-3); }
.collected.warn { color: var(--warn); }
/* 不采集的行压暗；改动过还没保存的行左侧标一条强调色 */
.skip .cat-name strong, .skip .cat-name .nm, .skip select { color: var(--text-3); }
.cat-cell.skip { border-style: dashed; }
.dirty { box-shadow: inset 3px 0 0 var(--accent); }
@media (max-width: 640px) {
  .cat-head, .cat-body, .cat-foot { padding-left: 16px; padding-right: 16px; }
  .cat-search { flex: 1 1 100%; }
}
</style>
