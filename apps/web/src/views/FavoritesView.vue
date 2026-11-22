<script setup lang="ts">
import type { FavoriteFolder, FavoriteItem } from '@vodhub/shared';
import { computed, nextTick, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api.ts';
import MyTabs from '../components/MyTabs.vue';
import PosterCard from '../components/PosterCard.vue';

const route = useRoute();
const router = useRouter();

const items = ref<FavoriteItem[] | null>(null);
const folders = ref<FavoriteFolder[]>([]);
const error = ref('');
const sort = ref<'added' | 'updated' | 'title'>('added');
const status = ref<'all' | 'unseen' | 'started'>('all');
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
  return list;
});
const counts = computed(() => {
  const all = inFolder.value;
  const started = all.filter((i) => i.history).length;
  return { all: all.length, started, unseen: all.length - started };
});

function sub(i: FavoriteItem) {
  if (i.history) return `看到 ${i.history.epLabel}`;
  return i.following ? '在追 · 还没看' : '还没看';
}
function progress(i: FavoriteItem) {
  const h = i.history;
  return h && h.durationSec ? h.positionSec / h.durationSec : undefined;
}
const folderName = (id: number | null) => (id == null ? '' : (folders.value.find((f) => f.id === id)?.name ?? ''));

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
      <h1 class="title-serif">我的收藏</h1>
      <MyTabs />
    </div>

    <p v-if="error" class="error-box" role="alert">{{ error }}</p>
    <p v-if="!items && !error" class="empty">加载中…</p>
    <template v-else-if="items">
      <div v-if="!items.length && !undo && !folders.length" class="card blank">
        <p>还没有收藏。</p>
        <p class="faint small">在影片详情页点“收藏”，想看的、值得重看的都可以放在这里，还可以分组、写备注。和追剧不同，收藏不会发更新提醒。</p>
      </div>
      <template v-else>
        <nav class="folders" aria-label="分组">
          <button type="button" class="chip" :aria-pressed="folder === 'all'" @click="setFolder('all')">全部 <span class="mono">{{ items.length }}</span></button>
          <button v-for="f in folders" :key="f.id" type="button" class="chip" :aria-pressed="folder === f.id" @click="setFolder(f.id)">
            {{ f.name }} <span class="mono">{{ f.count }}</span>
          </button>
          <button v-if="folders.length" type="button" class="chip" :aria-pressed="folder === 'none'" @click="setFolder('none')">
            未分组 <span class="mono">{{ ungrouped }}</span>
          </button>
          <button type="button" class="chip add" :disabled="folderBusy" @click="newFolder()">＋ 新建分组</button>
        </nav>

        <div class="bar">
          <div class="chips" role="group" aria-label="筛选">
            <button type="button" class="chip sm" :aria-pressed="status === 'all'" @click="status = 'all'">全部 <span class="mono">{{ counts.all }}</span></button>
            <button type="button" class="chip sm" :aria-pressed="status === 'started'" @click="status = 'started'">看过 <span class="mono">{{ counts.started }}</span></button>
            <button type="button" class="chip sm" :aria-pressed="status === 'unseen'" @click="status = 'unseen'">还没看 <span class="mono">{{ counts.unseen }}</span></button>
          </div>
          <div class="bar-side">
            <template v-if="currentFolder">
              <button type="button" class="btn ghost small" @click="renameCurrent">重命名分组</button>
              <button type="button" class="btn ghost small" @click="deleteCurrent">删除分组</button>
            </template>
            <label class="sort">
              <span class="faint small">排序</span>
              <select v-model="sort" class="input">
                <option value="added">最近收藏</option>
                <option value="updated">最近更新</option>
                <option value="title">片名</option>
              </select>
            </label>
          </div>
        </div>

        <p v-if="undo" class="undo card" role="status">
          已取消收藏《{{ undo.video.title }}》
          <button type="button" class="btn small" @click="restore">撤销</button>
        </p>

        <p v-if="!shown.length" class="empty">{{ inFolder.length ? '没有符合条件的收藏' : '这个分组还是空的：在收藏的“编辑”里选择分组' }}</p>
        <ul v-else class="grid-posters tiles">
          <li v-for="i in shown" :key="i.video.id" class="tile">
            <PosterCard :video="i.video" :sub="sub(i)" :progress="progress(i)" />
            <p v-if="i.note" class="note" :title="i.note">{{ i.note }}</p>
            <p v-if="folder === 'all' && i.folderId != null" class="in-folder faint">{{ folderName(i.folderId) }}</p>
            <div class="tile-ops">
              <button type="button" class="btn ghost small op" :aria-label="`编辑 ${i.video.title} 的分组和备注`" @click="edit(i)">编辑</button>
              <button type="button" class="btn ghost small op" :aria-label="`取消收藏 ${i.video.title}`" @click="remove(i)">取消收藏</button>
            </div>
          </li>
        </ul>
      </template>
    </template>

    <dialog ref="dlg" class="dlg card" aria-labelledby="dlg-title" @close="editing = null">
      <form v-if="editing" method="dialog" class="dlg-form" @submit.prevent="saveEdit">
        <h2 id="dlg-title">《{{ editing.video.title }}》</h2>
        <label class="field">
          分组
          <div class="row">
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
          <button type="button" class="btn ghost" @click="dlg?.close()">取消</button>
          <button type="submit" class="btn primary" :disabled="saving">保存</button>
        </div>
      </form>
    </dialog>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { margin: 0; font-size: 28px; }
.blank { padding: 28px; text-align: center; }
.blank p { margin: 4px 0; }
.small { font-size: 13px; }
.folders { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 12px; }
.bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
.bar-side { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.chips { display: flex; gap: 6px; flex-wrap: wrap; }
.chip { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--line); background: transparent; color: var(--text-2); cursor: pointer; font: inherit; font-size: 14px; }
.chip[aria-pressed='true'] { background: var(--surface-2); color: var(--accent); border-color: transparent; }
.chip.add { border-style: dashed; }
.chip.sm { min-height: 32px; font-size: 13px; padding: 0 12px; }
.sort { display: flex; align-items: center; gap: 8px; }
.sort .input { min-height: 36px; width: auto; }
.undo { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 14px; margin: 0 0 16px; }
.tiles { list-style: none; margin: 0; padding: 0; }
.tile { display: grid; gap: 4px; align-content: start; min-width: 0; }
.note { margin: 0; font-size: 13px; color: var(--text-2); display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.in-folder { margin: 0; font-size: 12px; }
.tile-ops { display: flex; gap: 2px; flex-wrap: wrap; }
.op { color: var(--text-3); padding-left: 8px; padding-right: 8px; }
.op:hover { color: var(--text); }

.dlg { width: min(440px, calc(100vw - 32px)); padding: 22px 24px; color: var(--text); border: 1px solid var(--line); }
.dlg::backdrop { background: rgba(0, 0, 0, 0.6); }
.dlg-form { display: grid; gap: 14px; }
.dlg h2 { margin: 0; font-size: 18px; font-family: var(--serif); }
.row { display: flex; gap: 8px; }
.row .input { flex: 1; min-width: 0; }
textarea.input { resize: vertical; font: inherit; }
.ops { display: flex; justify-content: flex-end; gap: 8px; }
.bad { color: var(--bad); margin: 0; }
</style>
