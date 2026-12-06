<script setup lang="ts">
import type { FavoriteFolder, FavoriteItem, VideoCard } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api.ts';
import FavoriteEditSheet from '../components/favorites/FavoriteEditSheet.vue';
import MyTabs from '../components/MyTabs.vue';
import {
  type FavoriteFolderFilter,
  type FavoriteSortKey,
  type FavoriteStatusFilter,
  countFavoriteStatuses,
  filterFavorites,
} from '../lib/myPages.ts';
import { ago } from '../lib/time.ts';

const route = useRoute();
const router = useRouter();

const items = ref<FavoriteItem[] | null>(null);
const folders = ref<FavoriteFolder[]>([]);
const error = ref('');
const sort = ref<FavoriteSortKey>('added');
const status = ref<FavoriteStatusFilter>('all');

const VIEW_KEY = 'vodhub.favView';
const view = ref<'grid' | 'list'>(localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid');
watch(view, (v) => localStorage.setItem(VIEW_KEY, v));

const isMobile = ref(false);
function updateViewport() {
  isMobile.value = window.matchMedia('(max-width: 640px)').matches;
}

const undo = ref<FavoriteItem | null>(null);
const broken = reactive(new Set<number>());
const followBusy = ref(new Set<number>());

async function load() {
  try {
    const d = await api.favorites();
    items.value = d.items;
    folders.value = d.folders;
  } catch (e) {
    error.value = (e as Error).message;
  }
}

onMounted(() => {
  updateViewport();
  window.addEventListener('resize', updateViewport);
  void load();
});
onBeforeUnmount(() => window.removeEventListener('resize', updateViewport));

// ---------------------------------------------------------------- 片单筛选（同步到地址栏）

const folder = computed<FavoriteFolderFilter>(() => {
  const f = route.query.folder;
  if (f === 'none') return 'none';
  const n = Number(f);
  return Number.isInteger(n) && folders.value.some((x) => x.id === n) ? n : 'all';
});
const setFolder = (f: FavoriteFolderFilter) =>
  void router.replace({ query: f === 'all' ? {} : { folder: String(f) } });

const currentFolder = computed(() =>
  typeof folder.value === 'number' ? folders.value.find((f) => f.id === folder.value) : undefined,
);
const ungroupedCount = computed(() => (items.value ?? []).filter((i) => i.folderId == null).length);

const folderChips = computed(() => {
  const all = items.value ?? [];
  const rows: { key: FavoriteFolderFilter; name: string; count: number }[] = [
    { key: 'all', name: '全部收藏', count: all.length },
    ...folders.value.map((f) => ({ key: f.id, name: f.name, count: f.count })),
  ];
  if (folders.value.length && ungroupedCount.value > 0) {
    rows.push({ key: 'none', name: '未分组', count: ungroupedCount.value });
  }
  return rows;
});

const inFolder = computed(() =>
  filterFavorites(items.value ?? [], { folder: folder.value, status: 'all', sort: 'added' }),
);
const counts = computed(() => countFavoriteStatuses(inFolder.value));
const shown = computed(() =>
  filterFavorites(items.value ?? [], { folder: folder.value, status: status.value, sort: sort.value }),
);
const totalUnseen = computed(() => (items.value ?? []).filter((i) => !i.history).length);

watch(counts, (c) => {
  if (status.value !== 'all' && c[status.value] === 0) status.value = 'all';
});

// ---------------------------------------------------------------- 文案与展示

const TINTS = ['#3b2a20', '#23303f', '#2b3a2a', '#402626', '#33243d', '#1f3340', '#3a2e33', '#22332e'];
const tint = (id: number) => TINTS[id % TINTS.length]!;
const folderName = (id: number | null) => (id == null ? '' : (folders.value.find((f) => f.id === id)?.name ?? ''));

function statusText(v: VideoCard) {
  if (!v.isFinished && v.latestEp && v.latestEp > 1) return `更新至 ${v.latestEp}`;
  if (v.isFinished && v.totalEps && v.totalEps > 1) return `全 ${v.totalEps} 集`;
  return v.remarks ?? '';
}

function pct(i: FavoriteItem) {
  const h = i.history;
  return h && h.durationSec ? Math.min(1, h.positionSec / h.durationSec) : undefined;
}

function subText(i: FavoriteItem) {
  const h = i.history;
  if (h) {
    const p = pct(i);
    if (p !== undefined && p >= 0.95) return `看完 ${h.epLabel}`;
    const left = h.durationSec ? Math.round((h.durationSec - h.positionSec) / 60) : 0;
    return left > 0 ? `看到 ${h.epLabel} · 剩 ${left} 分` : `看到 ${h.epLabel}`;
  }
  return ['还没看', i.video.year, i.video.area].filter(Boolean).join(' · ');
}

// ---------------------------------------------------------------- 收藏 / 追剧操作

async function removeItem(i: FavoriteItem) {
  error.value = '';
  try {
    await api.unfavorite(i.video.id);
    items.value = (items.value ?? []).filter((x) => x.video.id !== i.video.id);
    folders.value = folders.value.map((f) => (f.id === i.folderId ? { ...f, count: Math.max(0, f.count - 1) } : f));
    undo.value = i;
  } catch (e) {
    error.value = (e as Error).message;
  }
}

async function restoreUndo() {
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

async function toggleFollow(i: FavoriteItem) {
  const id = i.video.id;
  if (followBusy.value.has(id)) return;
  const nextBusy = new Set(followBusy.value);
  nextBusy.add(id);
  followBusy.value = nextBusy;
  error.value = '';
  try {
    if (i.following) await api.unfollow(id);
    else await api.follow(id, true);
    items.value = (items.value ?? []).map((x) => (x.video.id === id ? { ...x, following: !i.following } : x));
    if (editing.value?.video.id === id) {
      editing.value = { ...editing.value, following: !i.following };
    }
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    const done = new Set(followBusy.value);
    done.delete(id);
    followBusy.value = done;
  }
}

// ---------------------------------------------------------------- 统一编辑抽屉 / 弹窗

const editing = ref<FavoriteItem | null>(null);
const saving = ref(false);
const sheetError = ref('');

function openEdit(i: FavoriteItem) {
  editing.value = i;
  sheetError.value = '';
}

async function saveEdit(patch: { folderId: number | null; note: string }) {
  const i = editing.value;
  if (!i) return;
  saving.value = true;
  sheetError.value = '';
  try {
    await api.updateFavorite(i.video.id, patch);
    editing.value = null;
    await load();
  } catch (e) {
    sheetError.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}

async function removeFromSheet() {
  const i = editing.value;
  if (!i) return;
  editing.value = null;
  await removeItem(i);
}

// ---------------------------------------------------------------- 片单内联管理弹窗（零原生 prompt/confirm）

type FolderDialogMode = 'create' | 'rename' | 'delete' | null;
const folderDialog = ref<FolderDialogMode>(null);
const folderNameInput = ref('');
const folderBusy = ref(false);
const folderDialogErr = ref('');

function openCreateFolder() {
  folderDialog.value = 'create';
  folderNameInput.value = '';
  folderDialogErr.value = '';
}

function openRenameFolder() {
  if (!currentFolder.value) return;
  folderDialog.value = 'rename';
  folderNameInput.value = currentFolder.value.name;
  folderDialogErr.value = '';
}

function openDeleteFolder() {
  if (!currentFolder.value) return;
  folderDialog.value = 'delete';
  folderDialogErr.value = '';
}

async function createFolderByName(name: string, selectAfter = false) {
  folderBusy.value = true;
  folderDialogErr.value = '';
  sheetError.value = '';
  try {
    const f = await api.createFolder(name);
    folders.value = [...folders.value, f];
    if (selectAfter) setFolder(f.id);
    folderDialog.value = null;
  } catch (e) {
    const msg = (e as Error).message;
    folderDialogErr.value = msg;
    sheetError.value = msg;
  } finally {
    folderBusy.value = false;
  }
}

async function submitFolderDialog() {
  if (folderDialog.value === 'create') {
    const name = folderNameInput.value.trim();
    if (!name) return;
    await createFolderByName(name, true);
    return;
  }
  if (folderDialog.value === 'rename' && currentFolder.value) {
    const name = folderNameInput.value.trim();
    if (!name || name === currentFolder.value.name) {
      folderDialog.value = null;
      return;
    }
    folderBusy.value = true;
    folderDialogErr.value = '';
    try {
      await api.renameFolder(currentFolder.value.id, name);
      folderDialog.value = null;
      await load();
    } catch (e) {
      folderDialogErr.value = (e as Error).message;
    } finally {
      folderBusy.value = false;
    }
    return;
  }
  if (folderDialog.value === 'delete' && currentFolder.value) {
    folderBusy.value = true;
    folderDialogErr.value = '';
    try {
      await api.deleteFolder(currentFolder.value.id);
      folderDialog.value = null;
      setFolder('all');
      await load();
    } catch (e) {
      folderDialogErr.value = (e as Error).message;
    } finally {
      folderBusy.value = false;
    }
  }
}
</script>

<template>
  <div class="container page">
    <div class="head">
      <div class="title">
        <h1 class="title-serif">我的收藏</h1>
        <span v-if="items?.length" class="summary">
          共 <b>{{ items.length }}</b> 部 · {{ totalUnseen ? `${totalUnseen} 部还没看` : '都看过了' }}<template v-if="folders.length"> · {{ folders.length }} 个片单</template>
        </span>
      </div>
      <MyTabs />
    </div>

    <p v-if="error" class="error-box" role="alert">{{ error }}</p>
    <p v-if="!items && !error" class="empty">加载中…</p>

    <template v-else-if="items">
      <div v-if="!items.length && !undo && !folders.length" class="card blank">
        <p class="blank-title title-serif">还没有收藏</p>
        <p class="faint small">在影片详情页点「收藏」，想看的、值得重看的都可以放进片单并写备注。收藏不会发更新提醒，想追踪更新可随时一键转为追剧。</p>
        <RouterLink to="/" class="btn primary">去首页逛逛</RouterLink>
      </div>

      <template v-else>
        <!-- Single-row Folder Capsule Strip (mirrors FollowingView's ticker strip) -->
        <div class="folder-strip" role="region" aria-label="我的片单">
          <div class="folder-chips">
            <span class="strip-label">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
              </svg>
              我的片单
            </span>
            <button
              v-for="f in folderChips"
              :key="String(f.key)"
              type="button"
              class="f-chip"
              :class="{ on: folder === f.key }"
              :aria-current="folder === f.key ? 'page' : undefined"
              @click="setFolder(f.key)"
            >
              {{ f.name }}
              <span class="mono">{{ f.count }}</span>
            </button>
          </div>
          <div class="folder-ops">
            <template v-if="currentFolder">
              <button type="button" class="btn ghost small" @click="openRenameFolder">重命名</button>
              <button type="button" class="btn ghost small danger" @click="openDeleteFolder">删除片单</button>
            </template>
            <button type="button" class="btn small" @click="openCreateFolder">+ 新建片单</button>
          </div>
        </div>

        <!-- Unified Toolbar matching FollowingView -->
        <div class="toolbar">
          <div class="toolbar-left" role="group" aria-label="状态筛选">
            <button type="button" class="pill" :class="{ on: status === 'all' }" @click="status = 'all'">
              全部 <span class="mono">{{ counts.all }}</span>
            </button>
            <button v-if="counts.unseen" type="button" class="pill" :class="{ on: status === 'unseen' }" @click="status = 'unseen'">
              还没看 <span class="mono">{{ counts.unseen }}</span>
            </button>
            <button v-if="counts.started" type="button" class="pill" :class="{ on: status === 'started' }" @click="status = 'started'">
              看过 <span class="mono">{{ counts.started }}</span>
            </button>
            <button v-if="counts.following" type="button" class="pill" :class="{ on: status === 'following' }" @click="status = 'following'">
              已在追 <span class="mono">{{ counts.following }}</span>
            </button>
          </div>

          <div class="toolbar-right">
            <select v-model="sort" class="select-pill" aria-label="排序方式">
              <option value="added">最近收藏</option>
              <option value="updated">最近更新</option>
              <option value="title">按片名</option>
            </select>
            <div v-if="!isMobile" class="seg" role="group" aria-label="显示方式">
              <button type="button" :class="{ on: view === 'grid' }" @click="view = 'grid'">海报墙</button>
              <button type="button" :class="{ on: view === 'list' }" @click="view = 'list'">笔记列表</button>
            </div>
          </div>
        </div>

        <p v-if="undo" class="undo" role="status">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
            <path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" />
          </svg>
          <span class="grow">已取消收藏《{{ undo.video.title }}》</span>
          <button type="button" class="undo-btn" @click="restoreUndo">撤销</button>
        </p>

        <div v-if="!shown.length" class="card blank compact">
          <p class="faint">{{ inFolder.length ? '当前筛选条件下没有收藏' : '这个片单还是空的：在影片的「编辑 / 备注」里可将其加入此片单' }}</p>
        </div>

        <!-- Mobile Portrait: Single-Column Compact Horizontal Cards (matches FollowingView mobile) -->
        <ul v-else-if="isMobile" class="mob-list">
          <li v-for="i in shown" :key="i.video.id" class="mob-card">
            <RouterLink :to="`/v/${i.video.id}`" class="mob-poster" :style="{ background: tint(i.video.id) }" :aria-label="`${i.video.title} 详情`">
              <img v-if="i.video.poster && !broken.has(i.video.id)" :src="i.video.poster" alt="" loading="lazy" referrerpolicy="no-referrer" @error="broken.add(i.video.id)" />
              <span v-else class="glyph sm title-serif" aria-hidden="true">{{ i.video.title.slice(0, 2) }}</span>
              <span v-if="pct(i) !== undefined" class="edge" aria-hidden="true"><i :style="{ width: `${(pct(i) ?? 0) * 100}%` }" /></span>
            </RouterLink>
            <div class="mob-body">
              <div class="mob-head">
                <RouterLink :to="`/v/${i.video.id}`" class="mob-name">{{ i.video.title }}</RouterLink>
                <span v-if="i.following" class="state-pill fresh">在追</span>
                <span v-else-if="statusText(i.video)" class="state-pill muted">{{ statusText(i.video) }}</span>
              </div>
              <span class="mob-sub">{{ subText(i) }}</span>
              <p v-if="i.note" class="mob-note">“{{ i.note }}”</p>
              <div class="mob-ops">
                <RouterLink :to="`/play/${i.video.id}`" class="btn small mob-play" :class="{ primary: !i.history }">
                  ▶ {{ i.history ? '继续看' : '开始看' }}
                </RouterLink>
                <button type="button" class="btn ghost small" @click="openEdit(i)">片单 / 备注</button>
              </div>
            </div>
          </li>
        </ul>

        <!-- Desktop Poster Wall (Uniform Baseline + Hover Quick Actions) -->
        <ul v-else-if="view === 'grid'" class="fav-grid">
          <li v-for="i in shown" :key="i.video.id" class="fav-card">
            <div class="fav-poster-box">
              <RouterLink :to="`/v/${i.video.id}`" class="cover" :style="{ background: tint(i.video.id) }" :aria-label="`${i.video.title} 详情`">
                <img v-if="i.video.poster && !broken.has(i.video.id)" :src="i.video.poster" alt="" loading="lazy" referrerpolicy="no-referrer" @error="broken.add(i.video.id)" />
                <span v-else class="glyph title-serif" aria-hidden="true">{{ i.video.title.slice(0, 2) }}</span>
                <span v-if="i.following" class="pill-follow">在追</span>
                <span v-if="statusText(i.video)" class="pill-status">{{ statusText(i.video) }}</span>
                <span v-if="pct(i) !== undefined" class="edge" aria-hidden="true"><i :style="{ width: `${(pct(i) ?? 0) * 100}%` }" /></span>
              </RouterLink>
              <div class="hover-bar">
                <RouterLink :to="`/play/${i.video.id}`" class="btn primary small">▶ {{ i.history ? '继续看' : '开始看' }}</RouterLink>
                <button type="button" class="btn small" @click="openEdit(i)">备注</button>
              </div>
            </div>
            <div class="fav-body">
              <div class="fav-title-row">
                <RouterLink :to="`/v/${i.video.id}`" class="tname" :title="i.video.title">{{ i.video.title }}</RouterLink>
                <button type="button" class="more" :aria-label="`编辑 ${i.video.title}`" @click="openEdit(i)">⋯</button>
              </div>
              <span class="tsub" :class="{ seen: i.history }">{{ subText(i) }}</span>
              <div class="fav-meta-row">
                <span class="fav-note-line" :title="i.note || '暂无备注'">
                  <template v-if="i.note">“{{ i.note }}”</template>
                  <span v-else class="faint">暂无备注</span>
                </span>
                <span v-if="folder === 'all' && i.folderId != null" class="tfolder">
                  <i aria-hidden="true" />{{ folderName(i.folderId) }}
                </span>
              </div>
            </div>
          </li>
        </ul>

        <!-- Desktop Editorial Note List (Matches FollowingView Row Cards) -->
        <ul v-else class="fav-list">
          <li v-for="i in shown" :key="i.video.id" class="fav-row">
            <RouterLink :to="`/v/${i.video.id}`" class="thumb" :style="{ background: tint(i.video.id) }" :aria-label="`${i.video.title} 详情`">
              <img v-if="i.video.poster && !broken.has(i.video.id)" :src="i.video.poster" alt="" loading="lazy" referrerpolicy="no-referrer" @error="broken.add(i.video.id)" />
              <span v-else class="glyph sm title-serif" aria-hidden="true">{{ i.video.title.slice(0, 1) }}</span>
              <span v-if="pct(i) !== undefined" class="edge" aria-hidden="true"><i :style="{ width: `${(pct(i) ?? 0) * 100}%` }" /></span>
            </RouterLink>

            <div class="row-main">
              <div class="row-head">
                <RouterLink :to="`/v/${i.video.id}`" class="row-title">{{ i.video.title }}</RouterLink>
                <span v-if="i.following" class="state-pill fresh">在追</span>
                <span v-if="statusText(i.video)" class="state-pill muted">{{ statusText(i.video) }}</span>
                <span v-if="i.folderId != null && folder === 'all'" class="row-folder">· {{ folderName(i.folderId) }}</span>
              </div>
              <div class="row-sub">
                <span>{{ subText(i) }}</span>
                <span v-if="pct(i) !== undefined" class="mini-prog">
                  <span class="mini-track" aria-hidden="true"><i :style="{ width: `${Math.round((pct(i) ?? 0) * 100)}%` }" /></span>
                  <span class="mono faint">{{ Math.round((pct(i) ?? 0) * 100) }}%</span>
                </span>
                <span class="faint">收藏于 {{ ago(i.addedAt) }}</span>
              </div>
            </div>

            <div class="row-note-box" :class="{ empty: !i.note }">
              <template v-if="i.note">“{{ i.note }}”</template>
              <template v-else>点击右侧「编辑」可写观影备注</template>
            </div>

            <div class="row-ops">
              <RouterLink :to="`/play/${i.video.id}`" class="btn small" :class="{ primary: !i.history }">
                ▶ {{ i.history ? '继续看' : '开始看' }}
              </RouterLink>
              <button
                v-if="!i.following"
                type="button"
                class="btn ghost small"
                :disabled="followBusy.has(i.video.id)"
                @click="toggleFollow(i)"
              >
                + 追剧
              </button>
              <button type="button" class="btn ghost small" @click="openEdit(i)">编辑</button>
            </div>
          </li>
        </ul>
      </template>
    </template>

    <!-- Unified Favorite Edit Sheet / Modal -->
    <FavoriteEditSheet
      :item="editing"
      :folders="folders"
      :saving="saving"
      :follow-busy="editing ? followBusy.has(editing.video.id) : false"
      :folder-busy="folderBusy"
      :error="sheetError"
      @close="editing = null"
      @save="saveEdit"
      @create-folder="createFolderByName($event, false)"
      @toggle-follow="editing && toggleFollow(editing)"
      @remove="removeFromSheet"
    />

    <!-- Inline Folder Create / Rename / Delete Dialog (replaces browser prompt/confirm) -->
    <Teleport to="body">
      <div v-if="folderDialog" class="fd-backdrop" @click.self="folderDialog = null">
        <form class="fd-card" role="dialog" aria-modal="true" @submit.prevent="submitFolderDialog">
          <h2 class="title-serif">
            {{ folderDialog === 'create' ? '新建片单' : folderDialog === 'rename' ? '重命名片单' : `删除片单「${currentFolder?.name}」` }}
          </h2>
          <template v-if="folderDialog !== 'delete'">
            <input
              v-model="folderNameInput"
              class="input"
              maxlength="20"
              autofocus
              placeholder="输入片单名称（最多 20 字）"
              :disabled="folderBusy"
            />
          </template>
          <p v-else class="faint small" style="margin: 0">
            里面的 {{ currentFolder?.count ?? 0 }} 部收藏会移入「未分组」，不会取消收藏。
          </p>
          <p v-if="folderDialogErr" class="fd-err" role="alert">{{ folderDialogErr }}</p>
          <div class="fd-ops">
            <button type="button" class="btn ghost small" :disabled="folderBusy" @click="folderDialog = null">取消</button>
            <button
              type="submit"
              class="btn small"
              :class="folderDialog === 'delete' ? 'danger' : 'primary'"
              :disabled="folderBusy || (folderDialog !== 'delete' && !folderNameInput.trim())"
            >
              {{ folderDialog === 'delete' ? '确认删除' : '确定' }}
            </button>
          </div>
        </form>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.head { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { margin: 0; font-size: 30px; }
.title { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; }
.summary { font-size: 14px; color: var(--text-3); }
.summary b { color: var(--accent-text); font-weight: 600; }
.small { font-size: 13px; }
.grow { flex: 1; }
.danger { color: var(--bad-text); }

.blank { padding: 40px 28px; text-align: center; display: grid; justify-items: center; gap: 10px; }
.blank.compact { padding: 28px 20px; }
.blank p { margin: 0; max-width: 480px; }
.blank-title { font-size: 20px; }

/* Single-Row Folder Capsule Strip */
.folder-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  padding: 9px 14px;
  margin-bottom: 16px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--rim);
  flex-wrap: wrap;
}
.folder-chips { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; flex: 1; min-width: 0; }
.strip-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-2);
  padding-right: 12px;
  border-right: 1px solid var(--line);
  white-space: nowrap;
}
.strip-label svg { color: var(--accent-text); }
.f-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--line-soft);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: 12.5px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.f-chip:hover { color: var(--text); border-color: var(--line-strong); }
.f-chip.on {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
  font-weight: 600;
}
.f-chip .mono { font-size: 11.5px; opacity: 0.85; }
.folder-ops { display: inline-flex; align-items: center; gap: 6px; flex: none; }

/* Toolbar */
.toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; flex-wrap: wrap; }
.toolbar-left, .toolbar-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 13px;
  border-radius: 999px;
  border: 1px solid var(--line-soft);
  background: var(--surface);
  color: var(--text-2);
  font-size: 12.5px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.pill:hover { color: var(--text); border-color: var(--line); }
.pill.on { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent-text); font-weight: 600; }
.pill .mono { font-size: 11.5px; opacity: 0.85; }

.select-pill {
  height: 34px;
  padding: 0 11px;
  border-radius: var(--r-sm);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-2);
  font-size: 12.5px;
  cursor: pointer;
}
.seg {
  display: inline-flex;
  padding: 3px;
  border-radius: 9px;
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--rim);
  gap: 2px;
}
.seg button {
  height: 28px;
  padding: 0 12px;
  border-radius: 6px;
  border: 0;
  background: transparent;
  color: var(--text-2);
  font-size: 12.5px;
  cursor: pointer;
  white-space: nowrap;
}
.seg button:hover { color: var(--text); }
.seg button.on { background: var(--surface-3); color: var(--text); font-weight: 600; box-shadow: var(--rim); }

.undo {
  margin: 0 0 16px;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 9px 10px 9px 14px;
  border-radius: var(--radius);
  background: var(--surface-2);
  border: 1px solid var(--line);
  font-size: 13.5px;
  color: var(--text-3);
}
.undo .grow { color: var(--text); }
.undo-btn {
  height: 30px;
  padding: 0 12px;
  border-radius: var(--r-sm);
  border: 0;
  background: var(--accent-soft);
  color: var(--accent-text);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.state-pill {
  display: inline-flex;
  align-items: center;
  height: 21px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}
.state-pill.fresh { background: var(--accent-soft); color: var(--accent-text); border: 1px solid var(--accent-border); }
.state-pill.muted { background: var(--surface-2); color: var(--text-2); border: 1px solid var(--line); }

/* Desktop Poster Grid (5 Columns, Uniform Card Footer) */
.fav-grid { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 20px 16px; }
.fav-card {
  display: flex;
  flex-direction: column;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line-soft);
  box-shadow: var(--rim);
  overflow: hidden;
  transition: border-color var(--t-fast) var(--ease), transform var(--t-mid) var(--ease);
}
.fav-card:hover { border-color: var(--line-strong); transform: translateY(-2px); }
.fav-poster-box { position: relative; overflow: hidden; }
.cover {
  position: relative;
  aspect-ratio: 2 / 3;
  display: grid;
  place-items: center;
  overflow: hidden;
}
.cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transition: transform 320ms var(--ease); }
.fav-card:hover .cover img { transform: scale(1.04); }
.glyph { font-size: 28px; font-weight: 700; color: rgb(255 255 255 / 0.22); }
.glyph.sm { font-size: 18px; }
.pill-follow {
  position: absolute;
  left: 8px;
  top: 8px;
  height: 21px;
  padding: 0 8px;
  border-radius: 999px;
  background: rgb(var(--bg-rgb) / 0.84);
  border: 1px solid var(--accent-border);
  backdrop-filter: blur(6px);
  color: var(--accent-text);
  font-size: 11px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
}
.pill-status {
  position: absolute;
  right: 8px;
  top: 8px;
  max-width: calc(100% - 76px);
  padding: 0 7px;
  border-radius: 999px;
  background: rgb(var(--bg-rgb) / 0.82);
  border: 1px solid rgb(var(--ink-rgb) / 0.14);
  backdrop-filter: blur(6px);
  color: var(--text);
  font-size: 11px;
  line-height: 21px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.edge { position: absolute; left: 0; right: 0; bottom: 0; height: 3.5px; background: rgb(0 0 0 / 0.55); z-index: 2; }
.edge i { display: block; height: 100%; background: var(--accent); }

.hover-bar {
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: 10px;
  z-index: 4;
  display: flex;
  gap: 6px;
  opacity: 0;
  transform: translateY(4px);
  transition: opacity var(--t-fast) var(--ease), transform var(--t-fast) var(--ease);
}
.fav-card:hover .hover-bar, .fav-card:focus-within .hover-bar { opacity: 1; transform: translateY(0); }
.hover-bar .btn { flex: 1; min-height: 30px; padding: 0 8px; font-size: 12px; }

.fav-body { padding: 11px 12px 12px; display: flex; flex-direction: column; gap: 4px; flex: 1; }
.fav-title-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.tname { font-weight: 600; font-size: 14px; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tsub { font-size: 12px; color: var(--text-3); }
.tsub.seen { color: var(--text-2); }
.more {
  flex: none;
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: 0;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  display: grid;
  place-items: center;
}
.more:hover { background: var(--surface-2); color: var(--text); }

.fav-meta-row {
  margin-top: auto;
  padding-top: 7px;
  border-top: 1px solid var(--line-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  min-height: 24px;
}
.fav-note-line { flex: 1; min-width: 0; color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tfolder { flex: none; display: inline-flex; align-items: center; gap: 4px; color: var(--text-3); }
.tfolder i { width: 5px; height: 5px; border-radius: 2px; background: var(--accent); opacity: 0.72; }

/* Desktop Editorial Note List */
.fav-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.fav-row {
  display: grid;
  grid-template-columns: 52px minmax(220px, 1fr) minmax(240px, 1.1fr) auto;
  align-items: center;
  gap: 16px;
  padding: 12px 16px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line-soft);
  box-shadow: var(--rim);
  transition: border-color var(--t-fast) var(--ease);
}
.fav-row:hover { border-color: var(--line-strong); }
.thumb { position: relative; width: 52px; aspect-ratio: 2 / 3; border-radius: var(--r-xs); overflow: hidden; display: grid; place-items: center; }
.thumb img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.row-main { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.row-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.row-title { font-size: 15px; font-weight: 700; color: var(--text); }
.row-folder { font-size: 12px; color: var(--text-3); }
.row-sub { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 12.5px; color: var(--text-2); }
.mini-prog { display: inline-flex; align-items: center; gap: 7px; font-size: 11.5px; }
.mini-track { width: 72px; height: 4px; border-radius: 99px; background: var(--surface-3); overflow: hidden; }
.mini-track i { display: block; height: 100%; background: var(--accent); border-radius: 99px; }

.row-note-box {
  padding: 8px 12px;
  border-radius: var(--r-sm);
  background: var(--surface-0);
  border-left: 2px solid var(--accent-border);
  font-size: 12.5px;
  color: var(--text-2);
  line-height: 1.5;
}
.row-note-box.empty { background: transparent; border-left-color: var(--line-soft); color: var(--text-3); }
.row-ops { display: flex; align-items: center; gap: 6px; }

/* Mobile Single-Column Compact Horizontal Cards */
.mob-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.mob-card {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  gap: 12px;
  padding: 11px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line-soft);
  box-shadow: var(--rim);
}
.mob-poster { position: relative; width: 64px; aspect-ratio: 2 / 3; border-radius: var(--r-xs); overflow: hidden; display: grid; place-items: center; }
.mob-poster img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.mob-body { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.mob-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.mob-name { font-size: 15px; font-weight: 700; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mob-sub { font-size: 12px; color: var(--text-2); }
.mob-note {
  margin: 2px 0 0;
  padding: 5px 8px;
  border-radius: 6px;
  background: var(--surface-0);
  border-left: 2px solid var(--accent-border);
  font-size: 12px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mob-ops { display: flex; align-items: center; gap: 7px; margin-top: 4px; }
.mob-play { flex: 1; min-height: 36px; }

/* Inline Folder Dialog */
.fd-backdrop {
  position: fixed;
  inset: 0;
  z-index: 95;
  background: rgb(var(--bg-rgb) / 0.72);
  backdrop-filter: blur(6px);
  display: grid;
  place-items: center;
  padding: 20px;
}
.fd-card {
  width: min(380px, 100%);
  padding: 20px 22px;
  border-radius: var(--r-lg);
  background: var(--surface);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shadow-lg), var(--rim);
  display: grid;
  gap: 14px;
}
.fd-card h2 { margin: 0; font-size: 18px; }
.fd-err { margin: 0; font-size: 13px; color: var(--bad-text); }
.fd-ops { display: flex; justify-content: flex-end; gap: 8px; }

@media (max-width: 1100px) {
  .fav-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .fav-row { grid-template-columns: 52px minmax(0, 1fr) auto; }
  .row-note-box { grid-column: 2 / -1; }
}
@media (max-width: 820px) {
  .fav-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 640px) {
  h1 { font-size: 26px; }
  .folder-strip { padding: 8px 10px; }
  .folder-chips { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; }
  .strip-label { display: none; }
  .toolbar-left { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; max-width: 100%; }
}
</style>
