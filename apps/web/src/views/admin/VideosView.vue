<script setup lang="ts">
import type { AdminVideoDetail, AdminVideoRow, Paged } from '@vodhub/shared';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../../api.ts';
import AdminNav from '../../components/AdminNav.vue';
import PagerNav from '../../components/PagerNav.vue';

const route = useRoute();
const router = useRouter();
const q = ref(typeof route.query.q === 'string' ? route.query.q : '');
const list = ref<Paged<AdminVideoRow> | null>(null);
const selected = ref<AdminVideoDetail | null>(null);
const error = ref('');
const toast = ref('');
const busy = ref(false);
const mergeId = ref<number | null>(null);
const mergePreview = ref<AdminVideoDetail | null>(null);
const mergeError = ref('');
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function flash(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ''), 3500);
}

const page = () => Number(route.query.page ?? 1) || 1;

async function loadList() {
  try {
    list.value = await api.admin.videos(typeof route.query.q === 'string' ? route.query.q : '', page());
    error.value = '';
  } catch (e) {
    error.value = (e as Error).message;
  }
}

async function open(id: number) {
  mergeId.value = null;
  mergePreview.value = null;
  mergeError.value = '';
  try {
    selected.value = await api.admin.video(id);
  } catch (e) {
    flash((e as Error).message);
  }
}

function search() {
  void router.replace({ query: { q: q.value.trim() || undefined } });
}

watch(() => [route.query.q, route.query.page], loadList);
onMounted(loadList);
onBeforeUnmount(() => clearTimeout(toastTimer));

const ago = (iso: string) => new Date(iso).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

async function split(vsId: number, name: string) {
  const v = selected.value;
  if (!v || !confirm(`把「${name}」这个片源拆成一部独立的影片？之后采集也不会再自动并回来。`)) return;
  busy.value = true;
  try {
    const { videoId } = await api.admin.splitSource(vsId);
    flash(`已拆分为新影片 #${videoId}`);
    await Promise.all([open(v.video.id), loadList()]);
  } catch (e) {
    flash((e as Error).message);
  } finally {
    busy.value = false;
  }
}

async function previewMerge() {
  mergeError.value = '';
  mergePreview.value = null;
  const id = Number(mergeId.value);
  if (!id) return;
  if (id === selected.value?.video.id) {
    mergeError.value = '不能和自己合并';
    return;
  }
  try {
    mergePreview.value = await api.admin.video(id);
  } catch (e) {
    mergeError.value = (e as Error).message;
  }
}

async function merge() {
  const target = selected.value;
  const from = mergePreview.value;
  if (!target || !from) return;
  busy.value = true;
  try {
    await api.admin.mergeVideo(target.video.id, from.video.id);
    flash(`已把 #${from.video.id}「${from.video.title}」合并进来`);
    await Promise.all([open(target.video.id), loadList()]);
  } catch (e) {
    mergeError.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="container page">
    <AdminNav />
    <div class="head">
      <div>
        <h1 class="title-serif">影片管理</h1>
        <p class="faint">采集时同名同年份的影片会自动合并；自动合并错了可以在这里拆分，漏合并的可以手动合并。</p>
      </div>
      <form class="search" role="search" @submit.prevent="search">
        <label class="sr-only" for="vq">搜索影片</label>
        <input id="vq" v-model="q" class="input" placeholder="片名、拼音首字母或影片 ID" />
        <button type="submit" class="btn">搜索</button>
      </form>
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="toast" class="toast" role="status">{{ toast }}</p>

    <div class="layout">
      <section class="card list" aria-label="影片列表">
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr><th>ID</th><th>片名</th><th>分类</th><th>片源</th><th>更新</th></tr>
            </thead>
            <tbody>
              <tr v-for="v in list?.items ?? []" :key="v.id" :class="{ on: selected?.video.id === v.id }">
                <td class="mono faint">{{ v.id }}</td>
                <td>
                  <button type="button" class="link" @click="open(v.id)">{{ v.title }}</button>
                  <span v-if="v.year" class="faint"> · {{ v.year }}</span>
                  <span v-if="v.latestEp" class="faint"> · 第 {{ v.latestEp }} 集</span>
                </td>
                <td class="faint">{{ v.category ?? '未分类' }}</td>
                <td><span class="badge mono" :class="{ accent: v.sourceCount > 1 }">{{ v.sourceCount }}</span></td>
                <td class="mono faint">{{ ago(v.updatedAt) }}</td>
              </tr>
              <tr v-if="list && !list.items.length"><td colspan="5" class="faint">没有找到影片</td></tr>
            </tbody>
          </table>
        </div>
        <PagerNav v-if="list" :page="list.page" :total="list.total" :page-size="list.pageSize" @go="(p) => router.replace({ query: { ...route.query, page: p } })" />
      </section>

      <aside class="card side" aria-live="polite">
        <template v-if="selected">
          <div class="side-head">
            <div>
              <span class="mono faint">#{{ selected.video.id }}</span>
              <h2 class="title-serif">{{ selected.video.title }}</h2>
              <p class="faint meta">
                {{ selected.video.year ?? '年份未知' }} · {{ selected.video.category ?? '未分类' }}
                <template v-if="selected.video.latestEp"> · 更新到第 {{ selected.video.latestEp }} 集</template>
              </p>
              <p v-if="selected.video.aliases.length" class="faint meta">别名：{{ selected.video.aliases.join('、') }}</p>
            </div>
            <RouterLink :to="`/v/${selected.video.id}`" class="btn small ghost">前台查看</RouterLink>
          </div>

          <h3 class="h3">片源 {{ selected.sources.length }}</h3>
          <ul class="sources">
            <li v-for="s in selected.sources" :key="s.id" class="src">
              <div class="src-main">
                <strong>{{ s.sourceName }}</strong>
                <span class="faint">{{ s.remoteTitle }}</span>
                <span class="faint mono small">远端 ID {{ s.remoteVodId }} · {{ s.lines }} 条线路 · {{ s.episodes }} 集<template v-if="s.remarks"> · {{ s.remarks }}</template></span>
              </div>
              <button
                type="button"
                class="btn small ghost"
                :disabled="busy || selected.sources.length < 2"
                :title="selected.sources.length < 2 ? '只有一个片源，不能拆分' : '拆成一部独立的影片'"
                @click="split(s.id, `${s.sourceName} / ${s.remoteTitle}`)"
              >
                拆分
              </button>
            </li>
          </ul>

          <h3 class="h3">合并另一部影片到这里</h3>
          <form class="merge" @submit.prevent="previewMerge">
            <label class="sr-only" for="mid">要并入的影片 ID</label>
            <input id="mid" v-model.number="mergeId" class="input mono" type="number" min="1" placeholder="影片 ID" />
            <button type="submit" class="btn small">查看</button>
          </form>
          <p v-if="mergeError" class="error-box" role="alert">{{ mergeError }}</p>
          <div v-if="mergePreview" class="preview">
            <p>
              把 <strong>#{{ mergePreview.video.id }} {{ mergePreview.video.title }}</strong>
              <span class="faint">（{{ mergePreview.video.year ?? '年份未知' }}，{{ mergePreview.sources.length }} 个片源）</span>
              并入当前影片。它的片源、观看记录都会转过来，原影片会被删除。
            </p>
            <div class="row end">
              <button type="button" class="btn small ghost" @click="mergePreview = null">取消</button>
              <button type="button" class="btn small primary" :disabled="busy" @click="merge">确认合并</button>
            </div>
          </div>
        </template>
        <p v-else class="faint empty-side">在左侧选择一部影片，查看它的片源、拆分或合并。</p>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
.head h1 { margin: 0 0 6px; }
.head p { margin: 0; font-size: 14px; max-width: 640px; }
.search { display: flex; gap: 8px; flex: 0 1 380px; }
.search .input { flex: 1; }
.toast { position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); z-index: 60; margin: 0; padding: 10px 16px; border-radius: 8px; background: var(--surface-2); border: 1px solid var(--line); }
.layout { display: grid; grid-template-columns: minmax(0, 1fr) 400px; gap: 20px; align-items: start; }
.list { padding: 8px 0; }
.link { background: none; border: 0; padding: 6px 0; color: var(--text); font: inherit; cursor: pointer; text-align: left; }
.link:hover { color: var(--accent); }
tr.on td { background: var(--surface-2); }
.side { padding: 18px; position: sticky; top: 76px; display: grid; gap: 12px; }
.side-head { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; }
.side-head h2 { margin: 2px 0 4px; font-size: 22px; }
.meta { margin: 0; font-size: 13px; }
.h3 { margin: 6px 0 0; font-size: 14px; color: var(--text-2); }
.sources { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.src { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 8px; background: var(--surface-2); }
.src-main { display: grid; gap: 2px; min-width: 0; font-size: 14px; }
.small { font-size: 12px; }
.merge { display: flex; gap: 8px; }
.merge .input { flex: 1; }
.preview { padding: 12px; border-radius: 8px; border: 1px solid var(--line); font-size: 14px; display: grid; gap: 10px; }
.preview p { margin: 0; }
.row.end { justify-content: flex-end; }
.empty-side { margin: 0; font-size: 14px; }
@media (max-width: 960px) {
  .layout { grid-template-columns: 1fr; }
  .side { position: static; }
}
</style>
