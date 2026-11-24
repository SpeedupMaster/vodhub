<script setup lang="ts">
import type { FavoriteFolder, FavoriteItem, VideoCard } from '@vodhub/shared';
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api.ts';
import MyTabs from '../components/MyTabs.vue';
import { ago } from '../lib/time.ts';

const route = useRoute();
const router = useRouter();

const items = ref<FavoriteItem[] | null>(null);
const folders = ref<FavoriteFolder[]>([]);
const error = ref('');
const sort = ref<'added' | 'updated' | 'title'>('added');
const status = ref<'all' | 'unseen' | 'started'>('all');
/** 海报墙 / 列表，记在本机 */
const VIEW_KEY = 'vodhub.favView';
const view = ref<'grid' | 'list'>(localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid');
watch(view, (v) => localStorage.setItem(VIEW_KEY, v));
/** 刚取消的收藏，可以撤销 */
const undo = ref<FavoriteItem | null>(null);

async function load() {
  try {
    const d = await api.favorites();
    items.value = d.items;
    folders.value = d.folders;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);

// ---------------------------------------------------------------- 分组筛选（记在地址栏）

/** 'all' | 'none' | 分组 id */
const folder = computed<'all' | 'none' | number>(() => {
  const f = route.query.folder;
  if (f === 'none') return 'none';
  const n = Number(f);
  return Number.isInteger(n) && folders.value.some((x) => x.id === n) ? n : 'all';
});
const setFolder = (f: 'all' | 'none' | number) => void router.replace({ query: f === 'all' ? {} : { folder: String(f) } });
const currentFolder = computed(() => (typeof folder.value === 'number' ? folders.value.find((f) => f.id === folder.value) : undefined));
const ungrouped = computed(() => (items.value ?? []).filter((i) => i.folderId == null).length);

/** 左栏：每个分组用里面最近收藏的两部做封面 */
const TINTS = ['#3b2a20', '#23303f', '#2b3a2a', '#402626', '#33243d', '#1f3340', '#3a2e33', '#22332e'];
const tint = (id: number) => TINTS[id % TINTS.length];
function coversOf(list: FavoriteItem[]): VideoCard[] {
  return [...list].sort((a, b) => b.addedAt.localeCompare(a.addedAt)).slice(0, 2).map((i) => i.video);
}
const sideFolders = computed(() => {
  const all = items.value ?? [];
  const rows: { key: 'all' | 'none' | number; name: string; count: number; covers: VideoCard[] }[] = [
    { key: 'all', name: '全部收藏', count: all.length, covers: coversOf(all) },
    ...folders.value.map((f) => ({ key: f.id, name: f.name, count: f.count, covers: coversOf(all.filter((i) => i.folderId === f.id)) })),
  ];
  if (folders.value.length) rows.push({ key: 'none', name: '未分组', count: ungrouped.value, covers: coversOf(all.filter((i) => i.folderId == null)) });
  return rows;
});

const inFolder = computed(() => {
  const all = items.value ?? [];
  if (folder.value === 'all') return all;
  if (folder.value === 'none') return all.filter((i) => i.folderId == null);
  return all.filter((i) => i.folderId === folder.value);
});

const shown = computed(() => {
  let list = [...inFolder.value];
  if (status.value === 'unseen') list = list.filter((i) => !i.history);
  if (status.value === 'started') list = list.filter((i) => i.history);
  if (sort.value === 'updated') list.sort((a, b) => b.video.updatedAt.localeCompare(a.video.updatedAt));
  else if (sort.value === 'title') list.sort((a, b) => a.video.title.localeCompare(b.video.title, 'zh-CN'));
  else list.sort((a, b) => b.addedAt.localeCompare(a.addedAt));
  return list;
});
const counts = computed(() => {
  const all = inFolder.value;
  const started = all.filter((i) => i.history).length;
  return { all: all.length, started, unseen: all.length - started };
});
const totalUnseen = computed(() => (items.value ?? []).filter((i) => !i.history).length);

const folderTitle = computed(() => (folder.value === 'all' ? '全部收藏' : folder.value === 'none' ? '未分组' : (currentFolder.value?.name ?? '')));
const folderLine = computed(() => {
  const c = counts.value;
  if (!c.all) return '还是空的';
  const latest = inFolder.value.reduce((m, i) => (i.addedAt > m ? i.addedAt : m), '');
  return [`${c.all} 部`, c.started ? `${c.started} 部看过` : '都还没看', latest && `最近一次收藏在 ${ago(latest)}`].filter(Boolean).join(' · ');
});

// ---------------------------------------------------------------- 每部的文字

function status_(v: VideoCard) {
  // 和海报卡一致：合并多个源后的最新集数比单个源的备注更准
  if (!v.isFinished && v.latestEp && v.latestEp > 1) return `更新至 ${v.latestEp}`;
  if (v.isFinished && v.totalEps && v.totalEps > 1) return `全 ${v.totalEps} 集`;
  return v.remarks ?? '';
}
function pct(i: FavoriteItem) {
  const h = i.history;
  return h && h.durationSec ? Math.min(1, h.positionSec / h.durationSec) : undefined;
}
function sub(i: FavoriteItem) {
  const h = i.history;
  if (h) {
    const p = pct(i);
    if (p !== undefined && p >= 0.95) return `看完 ${h.epLabel}`;
    const left = h.durationSec ? Math.round((h.durationSec - h.positionSec) / 60) : 0;
    return left > 0 ? `看到 ${h.epLabel} · 剩 ${left} 分` : `看到 ${h.epLabel}`;
  }
  return ['还没看', i.video.year, i.video.area].filter(Boolean).join(' · ');
}
const folderName = (id: number | null) => (id == null ? '' : (folders.value.find((f) => f.id === id)?.name ?? ''));

/** 海报加载失败的影片 */
const broken = reactive(new Set<number>());

// ---------------------------------------------------------------- 取消收藏

async function remove(i: FavoriteItem) {
  try {
    await api.unfavorite(i.video.id);
    items.value = (items.value ?? []).filter((x) => x.video.id !== i.video.id);
    folders.value = folders.value.map((f) => (f.id === i.folderId ? { ...f, count: f.count - 1 } : f));
    undo.value = i;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
async function restore() {
  const i = undo.value;
  if (!i) return;
  undo.value = null;
  try {
    await api.favorite(i.video.id);
    if (i.folderId != null || i.note) await api.updateFavorite(i.video.id, { folderId: i.folderId, note: i.note });
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

// ---------------------------------------------------------------- 编辑（分组 + 备注）

const dlg = ref<HTMLDialogElement | null>(null);
const editing = ref<FavoriteItem | null>(null);
const form = ref<{ folderId: number | null; note: string }>({ folderId: null, note: '' });
const formError = ref('');
const saving = ref(false);

async function edit(i: FavoriteItem) {
  editing.value = i;
  form.value = { folderId: i.folderId, note: i.note };
  formError.value = '';
  await nextTick();
  dlg.value?.showModal();
}
async function saveEdit() {
  const i = editing.value;
  if (!i) return;
  saving.value = true;
  formError.value = '';
  try {
    await api.updateFavorite(i.video.id, { folderId: form.value.folderId, note: form.value.note });
    dlg.value?.close();
    await load();
  } catch (e) {
    formError.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
async function removeEditing() {
  const i = editing.value;
  if (!i) return;
  dlg.value?.close();
  await remove(i);
}

// ---------------------------------------------------------------- 分组管理

const folderBusy = ref(false);
async function newFolder(assign = false) {
  const name = prompt('新分组的名字（最多 20 个字）')?.trim();
  if (!name) return;
  folderBusy.value = true;
  try {
    const f = await api.createFolder(name);
    folders.value = [...folders.value, f];
    if (assign) form.value.folderId = f.id;
    else setFolder(f.id);
  } catch (e) {
    if (assign) formError.value = (e as Error).message;
    else error.value = (e as Error).message;
  } finally {
    folderBusy.value = false;
  }
}
async function renameCurrent() {
  const f = currentFolder.value;
  if (!f) return;
  const name = prompt('分组的新名字', f.name)?.trim();
  if (!name || name === f.name) return;
  try {
    await api.renameFolder(f.id, name);
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  }
}
async function deleteCurrent() {
  const f = currentFolder.value;
  if (!f) return;
  if (!confirm(`删除分组“${f.name}”？里面的 ${f.count} 部收藏会变成未分组，不会取消收藏。`)) return;
  try {
    await api.deleteFolder(f.id);
    setFolder('all');
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  }
}
</script>

<template>
  <div class="container page">
    <div class="head">
      <div class="title">
        <h1 class="title-serif">我的收藏</h1>
        <span v-if="items?.length" class="summary">{{ items.length }} 部 · {{ totalUnseen ? `${totalUnseen} 部还没看` : '都看过了' }}</span>
      </div>
      <MyTabs />
    </div>

    <p v-if="error" class="error-box" role="alert">{{ error }}</p>
    <p v-if="!items && !error" class="empty">加载中…</p>
    <template v-else-if="items">
      <div v-if="!items.length && !undo && !folders.length" class="card blank">
        <p class="blank-title title-serif">还没有收藏</p>
        <p class="faint small">在影片详情页点“收藏”，想看的、值得重看的都可以放在这里，还可以分组、写备注。和追剧不同，收藏不会发更新提醒。</p>
        <RouterLink to="/" class="btn">去首页逛逛</RouterLink>
      </div>
      <div v-else class="layout">
        <aside class="side" aria-labelledby="h-folders">
          <h2 id="h-folders" class="side-h">分组</h2>
          <nav class="folders" aria-labelledby="h-folders">
            <button
              v-for="f in sideFolders"
              :key="f.key"
              type="button"
              class="folder"
              :class="{ on: folder === f.key }"
              :aria-current="folder === f.key ? 'page' : undefined"
              @click="setFolder(f.key)"
            >
              <span class="stack" aria-hidden="true">
                <span v-for="(c, n) in f.covers" :key="c.id" class="sheet" :class="`s${n}`" :style="{ background: tint(c.id) }">
                  <img v-if="c.poster && !broken.has(c.id)" :src="c.poster" alt="" loading="lazy" referrerpolicy="no-referrer" @error="broken.add(c.id)" />
                </span>
                <span v-if="!f.covers.length" class="sheet s0 hollow" />
              </span>
              <span class="fname">{{ f.name }}</span>
              <span class="mono fcount">{{ f.count }}</span>
            </button>
            <button type="button" class="folder add" :disabled="folderBusy" @click="newFolder()">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
              新建分组
            </button>
          </nav>
          <p class="tip">收藏不会发更新提醒。想在出新集时收到通知，请在详情页点「追剧」。</p>
        </aside>

        <section class="main" aria-labelledby="h-folder">
          <div class="fhead">
            <div class="fhead-text">
              <h2 id="h-folder" class="title-serif">{{ folderTitle }}</h2>
              <span class="faint-2">{{ folderLine }}</span>
            </div>
            <template v-if="currentFolder">
              <button type="button" class="btn ghost small" @click="renameCurrent">重命名</button>
              <button type="button" class="btn ghost small danger" @click="deleteCurrent">删除分组</button>
            </template>
          </div>

          <div class="bar">
            <div class="seg" role="group" aria-label="观看状态">
              <button type="button" :aria-pressed="status === 'all'" @click="status = 'all'">全部 <span class="mono">{{ counts.all }}</span></button>
              <button type="button" :aria-pressed="status === 'started'" @click="status = 'started'">看过 <span class="mono">{{ counts.started }}</span></button>
              <button type="button" :aria-pressed="status === 'unseen'" @click="status = 'unseen'">还没看 <span class="mono">{{ counts.unseen }}</span></button>
            </div>
            <span class="grow" />
            <label class="sort">
              排序
              <select v-model="sort" class="input sm">
                <option value="added">最近收藏</option>
                <option value="updated">最近更新</option>
                <option value="title">片名</option>
              </select>
            </label>
            <div class="seg" role="group" aria-label="显示方式">
              <button type="button" class="icon" :aria-pressed="view === 'grid'" aria-label="海报墙" @click="view = 'grid'">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="3" width="7" height="9" rx="1" /><rect x="14" y="3" width="7" height="9" rx="1" /><rect x="3" y="15" width="7" height="6" rx="1" /><rect x="14" y="15" width="7" height="6" rx="1" /></svg>
              </button>
              <button type="button" class="icon" :aria-pressed="view === 'list'" aria-label="列表" @click="view = 'list'">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></svg>
              </button>
            </div>
          </div>

          <p v-if="undo" class="undo" role="status">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" /></svg>
            <span class="grow">已取消收藏《{{ undo.video.title }}》</span>
            <button type="button" class="undo-btn" @click="restore">撤销</button>
          </p>

          <p v-if="!shown.length" class="empty">{{ inFolder.length ? '没有符合条件的收藏' : '这个分组还是空的：在收藏的 ⋯ 菜单里选择分组' }}</p>

          <ul v-else-if="view === 'grid'" class="tiles">
            <li v-for="i in shown" :key="i.video.id" class="tile">
              <RouterLink :to="`/v/${i.video.id}`" class="cover" :style="{ background: tint(i.video.id) }" :aria-label="`${i.video.title} 详情`">
                <img v-if="i.video.poster && !broken.has(i.video.id)" :src="i.video.poster" alt="" loading="lazy" referrerpolicy="no-referrer" @error="broken.add(i.video.id)" />
                <span v-else class="glyph title-serif" aria-hidden="true">{{ i.video.title.slice(0, 2) }}</span>
                <span v-if="i.following" class="pill-follow">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z" /></svg>在追
                </span>
                <span v-if="status_(i.video)" class="pill-status">{{ status_(i.video) }}</span>
                <span v-if="pct(i) !== undefined" class="edge" aria-hidden="true"><i :style="{ width: `${(pct(i) ?? 0) * 100}%` }" /></span>
              </RouterLink>
              <div class="tile-foot">
                <div class="tile-text">
                  <RouterLink :to="`/v/${i.video.id}`" class="tname">{{ i.video.title }}</RouterLink>
                  <span class="tsub" :class="{ seen: i.history }">{{ sub(i) }}</span>
                  <span v-if="folder === 'all' && i.folderId != null" class="tfolder">{{ folderName(i.folderId) }}</span>
                </div>
                <button type="button" class="more" :aria-label="`${i.video.title} 的分组、备注和取消收藏`" @click="edit(i)">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="12" cy="19" r="1.8" /></svg>
                </button>
              </div>
              <p v-if="i.note" class="note" :title="i.note">“{{ i.note }}”</p>
            </li>
          </ul>

          <ul v-else class="rows">
            <li v-for="i in shown" :key="i.video.id" class="row-item">
              <RouterLink :to="`/v/${i.video.id}`" class="thumb" :style="{ background: tint(i.video.id) }" :aria-label="`${i.video.title} 详情`">
                <img v-if="i.video.poster && !broken.has(i.video.id)" :src="i.video.poster" alt="" loading="lazy" referrerpolicy="no-referrer" @error="broken.add(i.video.id)" />
                <span v-else class="glyph sm title-serif" aria-hidden="true">{{ i.video.title.slice(0, 1) }}</span>
                <span v-if="pct(i) !== undefined" class="edge" aria-hidden="true"><i :style="{ width: `${(pct(i) ?? 0) * 100}%` }" /></span>
              </RouterLink>
              <div class="row-body">
                <div class="row-title">
                  <RouterLink :to="`/v/${i.video.id}`" class="tname">{{ i.video.title }}</RouterLink>
                  <span v-if="i.following" class="badge accent">在追</span>
                  <span v-if="status_(i.video)" class="badge">{{ status_(i.video) }}</span>
                </div>
                <span class="tsub" :class="{ seen: i.history }">{{ sub(i) }}</span>
                <p v-if="i.note" class="note inline">“{{ i.note }}”</p>
              </div>
              <div class="row-meta">
                <span v-if="i.folderId != null && folder === 'all'" class="tfolder">{{ folderName(i.folderId) }}</span>
                <span class="faint xs">收藏于 {{ ago(i.addedAt) }}</span>
              </div>
              <button type="button" class="more" :aria-label="`${i.video.title} 的分组、备注和取消收藏`" @click="edit(i)">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="12" cy="19" r="1.8" /></svg>
              </button>
            </li>
          </ul>
        </section>
      </div>
    </template>

    <dialog ref="dlg" class="dlg card" aria-labelledby="dlg-title" @close="editing = null">
      <form v-if="editing" method="dialog" class="dlg-form" @submit.prevent="saveEdit">
        <h2 id="dlg-title">《{{ editing.video.title }}》</h2>
        <label class="field">
          分组
          <div class="dlg-row">
            <select v-model="form.folderId" class="input">
              <option :value="null">未分组</option>
              <option v-for="f in folders" :key="f.id" :value="f.id">{{ f.name }}</option>
            </select>
            <button type="button" class="btn ghost small" :disabled="folderBusy" @click="newFolder(true)">新建</button>
          </div>
        </label>
        <label class="field">
          备注
          <textarea v-model="form.note" class="input" rows="3" maxlength="200" placeholder="比如：朋友推荐、等完结再看" />
          <span class="faint small">{{ form.note.trim().length }} / 200</span>
        </label>
        <p v-if="formError" class="bad small" role="alert">{{ formError }}</p>
        <div class="ops">
          <button type="button" class="btn ghost danger" @click="removeEditing">取消收藏</button>
          <span class="grow" />
          <button type="button" class="btn ghost" @click="dlg?.close()">取消</button>
          <button type="submit" class="btn primary" :disabled="saving">保存</button>
        </div>
      </form>
    </dialog>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 28px; }
h1 { margin: 0; font-size: 32px; }
.title { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; }
.summary { font-size: 14px; color: var(--text-2); }
.small { font-size: 13px; }
.xs { font-size: 12px; }
.grow { flex: 1; }
.blank { padding: 40px 28px; text-align: center; display: grid; justify-items: center; gap: 8px; }
.blank p { margin: 0; max-width: 460px; }
.blank-title { font-size: 20px; }
.blank .btn { margin-top: 8px; }

.layout { display: grid; grid-template-columns: 232px minmax(0, 1fr); gap: 32px; align-items: start; }

/* 左栏分组 */
.side { display: grid; gap: 16px; position: sticky; top: 88px; }
.side-h { margin: 0 0 -10px; padding: 0 12px; font-size: 12px; font-weight: 500; letter-spacing: 0.06em; color: var(--text-3); }
.folders { display: grid; gap: 3px; }
.folder { display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 0 12px; border: 0; border-radius: var(--radius); background: transparent; color: var(--text-2); cursor: pointer; text-align: left; transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
.folder:hover { color: var(--text); background: var(--surface); }
.folder.on { background: var(--surface-2); color: var(--text); font-weight: 600; box-shadow: inset 3px 0 0 var(--accent), var(--rim); }
.folder.add { margin-top: 6px; border: 1px dashed var(--line); gap: 8px; font-size: 13.5px; }
.folder.add:hover { border-color: var(--accent-border); color: var(--accent); }
.stack { position: relative; flex: 0 0 26px; height: 32px; }
.sheet { position: absolute; width: 22px; height: 30px; border-radius: 4px; overflow: hidden; box-shadow: 0 0 0 1px rgb(255 248 235 / 0.1); }
.sheet img { width: 100%; height: 100%; object-fit: cover; }
.sheet.s0 { left: 0; bottom: 0; z-index: 1; }
.sheet.s1 { left: 4px; bottom: 3px; opacity: 0.55; }
.sheet.hollow { background: var(--surface-2); }
.fname { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fcount { font-size: 12px; color: var(--text-3); font-weight: 400; }
.tip { margin: 0; padding: 14px; border-radius: var(--r-md); background: var(--surface); border: 1px solid var(--line-soft); font-size: 13px; color: var(--text-3); line-height: 1.55; }

/* 右侧 */
.main { display: grid; gap: 18px; min-width: 0; }
.fhead { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px 10px; padding-bottom: 18px; border-bottom: 1px solid var(--line-soft); }
.fhead-text { flex: 1 1 240px; display: grid; gap: 4px; }
.fhead h2 { margin: 0; font-size: 26px; line-height: 1.25; font-weight: 700; }
.faint-2 { font-size: 14px; color: var(--text-2); }
.danger { color: var(--bad-text); }

.bar { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.seg { display: flex; padding: 3px; border-radius: var(--radius); background: var(--surface); border: 1px solid var(--line); box-shadow: var(--rim); }
.seg button { height: 32px; padding: 0 14px; border-radius: 7px; border: 0; background: transparent; color: var(--text-2); font-size: 13px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
.seg button:hover { color: var(--text); }
.seg button[aria-pressed='true'] { background: var(--surface-3); color: var(--text); font-weight: 600; box-shadow: var(--rim); }
.seg button .mono { color: var(--text-3); }
.seg button[aria-pressed='true'] .mono { color: var(--accent); }
.seg .icon { width: 36px; padding: 0; justify-content: center; }
.sort { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text-3); white-space: nowrap; }
.sort .input { width: auto; min-height: 36px; }

.undo { margin: 0; display: flex; align-items: center; gap: 12px; padding: 9px 10px 9px 14px; border-radius: var(--radius); background: var(--surface-2); border: 1px solid var(--line); font-size: 14px; color: var(--text-3); }
.undo .grow { color: var(--text); }
.undo-btn { height: 32px; padding: 0 12px; border-radius: var(--r-sm); border: 0; background: var(--accent-soft); color: var(--accent); font-size: 13px; font-weight: 600; cursor: pointer; }

/* 海报墙 */
.tiles { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(156px, 1fr)); gap: 28px 18px; }
.tile { display: grid; gap: 8px; align-content: start; min-width: 0; }
.cover { position: relative; aspect-ratio: 2 / 3; border-radius: var(--radius); overflow: hidden; box-shadow: 0 4px 16px rgb(0 0 0 / 0.34), inset 0 0 0 1px rgb(255 248 235 / 0.08); display: grid; place-items: center; transition: transform var(--t-mid) var(--ease), box-shadow var(--t-mid) var(--ease); }
.cover:hover { transform: translateY(-3px); box-shadow: 0 14px 32px rgb(0 0 0 / 0.5), 0 0 0 1px rgb(242 166 59 / 0.36); }
.cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transition: transform 320ms var(--ease); }
.cover:hover img { transform: scale(1.045); }
.glyph { font-size: 30px; font-weight: 700; color: rgb(255 255 255 / 0.18); }
.glyph.sm { font-size: 20px; }
.pill-follow { position: absolute; left: 8px; top: 8px; height: 22px; padding: 0 8px; border-radius: 999px; background: rgb(12 11 10 / 0.8); backdrop-filter: blur(6px); color: var(--accent); font-size: 11px; font-weight: 600; display: inline-flex; align-items: center; gap: 4px; }
.pill-status { position: absolute; right: 8px; top: 8px; max-width: calc(100% - 80px); padding: 0 6px; border-radius: 5px; background: rgb(12 11 10 / 0.8); backdrop-filter: blur(6px); color: var(--text); font-size: 11px; line-height: 20px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.edge { position: absolute; left: 0; right: 0; bottom: 0; height: 3.5px; background: rgb(255 255 255 / 0.16); }
.edge i { display: block; height: 100%; background: var(--accent); }
.tile-foot { display: flex; align-items: flex-start; gap: 4px; }
.tile-text { flex: 1; min-width: 0; display: grid; }
.tname { font-weight: 600; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tsub { font-size: 12px; color: var(--text-3); }
.tsub.seen { color: var(--text-2); }
.tfolder { font-size: 12px; color: var(--text-3); }
.tfolder::before { content: '▪ '; color: var(--accent); opacity: 0.65; }
.more { flex: none; width: 32px; height: 32px; margin-top: -2px; border-radius: var(--r-sm); border: 0; background: transparent; color: var(--text-3); cursor: pointer; display: grid; place-items: center; transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease); }
.more:hover { background: var(--surface-2); color: var(--text); }
.note { margin: 0; padding: 7px 9px; border-radius: var(--r-xs); background: var(--surface); border: 1px solid var(--line-soft); font-size: 12px; line-height: 1.5; color: var(--text-2); display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }

/* 列表 */
.rows { list-style: none; margin: 0; padding: 0; display: grid; }
.row-item { display: grid; grid-template-columns: 52px minmax(0, 1fr) auto 32px; align-items: center; gap: 14px; padding: 12px 6px; border-bottom: 1px solid var(--line-soft); border-radius: var(--r-sm); transition: background-color var(--t-fast) var(--ease); }
.row-item:hover { background: rgb(244 239 230 / 0.025); }
.thumb { position: relative; width: 52px; aspect-ratio: 2 / 3; border-radius: var(--r-xs); overflow: hidden; display: grid; place-items: center; }
.thumb img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.thumb .edge { height: 3px; }
.row-body { display: grid; gap: 2px; min-width: 0; }
.row-title { display: flex; align-items: center; gap: 8px; min-width: 0; }
.row-title .tname { min-width: 0; }
.note.inline { margin-top: 4px; max-width: 560px; -webkit-line-clamp: 1; line-clamp: 1; }
.row-meta { display: grid; justify-items: end; gap: 2px; white-space: nowrap; }

.dlg { width: min(440px, calc(100vw - 32px)); padding: 24px 26px; color: var(--text); border: 1px solid var(--line); border-radius: var(--r-lg); box-shadow: var(--shadow-lg), var(--rim); }
.dlg::backdrop { background: rgb(0 0 0 / 0.65); backdrop-filter: blur(6px); }
.dlg-form { display: grid; gap: 14px; }
.dlg h2 { margin: 0; font-size: 18px; font-family: var(--serif); }
.dlg-row { display: flex; gap: 8px; }
.dlg-row .input { flex: 1; min-width: 0; }
textarea.input { resize: vertical; font: inherit; }
.ops { display: flex; align-items: center; gap: 8px; }
.ops .danger { padding-left: 8px; padding-right: 8px; }
.bad { color: var(--bad); margin: 0; }

@media (max-width: 860px) {
  .layout { grid-template-columns: minmax(0, 1fr); gap: 20px; }
  .side { position: static; gap: 10px; }
  .side-h { display: none; }
  .folders { display: flex; gap: 6px; overflow-x: auto; margin: 0 -14px; padding: 0 14px 4px; scrollbar-width: none; }
  .folder { flex: none; min-height: 40px; border: 1px solid var(--line); border-radius: 999px; padding: 0 14px 0 8px; }
  .folder.on { border-color: transparent; }
  .folder.add { margin-top: 0; padding: 0 14px; }
  .stack { flex-basis: 20px; height: 26px; }
  .sheet { width: 17px; height: 24px; }
  .tip { display: none; }
}
@media (max-width: 640px) {
  h1 { font-size: 26px; }
  .fhead h2 { font-size: 22px; }
  .tiles { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 20px 10px; }
  .pill-status { display: none; }
  .bar .sort { order: 3; }
  .row-item { grid-template-columns: 44px minmax(0, 1fr) 32px; }
  .thumb { width: 44px; }
  .row-meta { display: none; }
}
</style>
