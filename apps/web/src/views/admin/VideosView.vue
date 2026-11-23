<script setup lang="ts">
import type { AdminVideoDetail, AdminVideoRow, MergeCandidateItem, MergeCandidateList, MergeSide, Paged } from '@vodhub/shared';
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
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
const sideEl = ref<HTMLElement | null>(null);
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
    // 窄屏时详情排在列表下面，选中后滚过去
    if (matchMedia('(max-width: 960px)').matches) {
      await nextTick();
      sideEl.value?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  } catch (e) {
    flash((e as Error).message);
  }
}

function search() {
  void router.replace({ query: { q: q.value.trim() || undefined } });
}

watch(() => [route.query.q, route.query.page], loadList);
onMounted(() => Promise.all([loadList(), loadMerges()]));
onBeforeUnmount(() => clearTimeout(toastTimer));

const multiOnPage = computed(() => list.value?.items.filter((v) => v.sourceCount > 1).length ?? 0);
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

// ---------- 待确认合并 ----------
const tab = computed(() => (route.query.tab === 'merge' ? 'merge' : 'all'));
const setTab = (t: 'all' | 'merge') => router.replace({ query: t === 'merge' ? { tab: 'merge' } : {} });
const merges = ref<MergeCandidateList | null>(null);
const skipped = ref(new Set<number>());
const scanning = ref(false);
const queue = computed(() => merges.value?.items.filter((i) => !skipped.value.has(i.id)) ?? []);

async function loadMerges() {
  try {
    merges.value = await api.admin.merges();
  } catch (e) {
    flash((e as Error).message);
  }
}
async function scan() {
  scanning.value = true;
  try {
    const r = await api.admin.scanMerges();
    flash(r.scanned ? `检查了 ${r.scanned} 部新影片，新增 ${r.found} 条待确认` : '没有新影片需要检查');
    await loadMerges();
  } catch (e) {
    flash((e as Error).message);
  } finally {
    scanning.value = false;
  }
}
async function resolve(item: MergeCandidateItem, action: 'merge' | 'reject', keep: 'target' | 'video' = 'target') {
  busy.value = true;
  try {
    await api.admin.resolveMerge(item.id, action, keep);
    if (action === 'merge') {
      const [kept, gone] = keep === 'target' ? [item.target, item.video] : [item.video, item.target];
      flash(`已把「${gone.title}」并入 #${kept.id}「${kept.title}」`);
    } else flash('已标记为不是同一部，以后不再提示');
    await Promise.all([loadMerges(), loadList()]);
  } catch (e) {
    flash((e as Error).message);
  } finally {
    busy.value = false;
  }
}
const FIELDS: { key: keyof MergeSide; label: string }[] = [
  { key: 'title', label: '片名' },
  { key: 'year', label: '年份' },
  { key: 'category', label: '分类' },
  { key: 'area', label: '地区' },
  { key: 'director', label: '导演' },
  { key: 'actors', label: '主演' },
  { key: 'latestEp', label: '集数' },
  { key: 'doubanId', label: '豆瓣 ID' },
  { key: 'sources', label: '片源' },
];
function cell(side: MergeSide, key: keyof MergeSide) {
  if (key === 'latestEp') return side.latestEp ? `${side.latestEp}${side.totalEps && side.totalEps > side.latestEp ? ` / ${side.totalEps}` : ''}` : '—';
  const v = side[key];
  if (Array.isArray(v)) return v.join('、') || '—';
  return v == null || v === '' ? '—' : String(v);
}
const differs = (i: MergeCandidateItem, key: keyof MergeSide) => key !== 'sources' && cell(i.video, key) !== cell(i.target, key);

// ---------- TMDB ----------
const tmdbForm = reactive({ open: false, id: null as number | null, type: 'tv' as 'tv' | 'movie', season: 1 as number | null });
const tmdbError = ref('');
async function tmdbAction(action: 'rematch' | 'none' | 'manual') {
  const v = selected.value;
  if (!v) return;
  tmdbError.value = '';
  busy.value = true;
  try {
    const body =
      action === 'manual'
        ? { action, tmdbId: Number(tmdbForm.id), type: tmdbForm.type, season: tmdbForm.type === 'tv' ? Number(tmdbForm.season) || null : null }
        : { action };
    const r = await api.admin.videoTmdb(v.video.id, body);
    v.tmdb = r.tmdb;
    tmdbForm.open = false;
    flash(r.tmdb?.status === 'none' ? 'TMDB 上没有匹配的条目' : `已关联 TMDB：${r.tmdb?.title ?? ''}`);
  } catch (e) {
    tmdbError.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
const tmdbLink = (t: NonNullable<AdminVideoDetail['tmdb']>) =>
  t.id ? `https://www.themoviedb.org/${t.type}/${t.id}${t.type === 'tv' && t.season ? `/season/${t.season}` : ''}` : null;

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

    <div class="vtabs" role="tablist" aria-label="影片管理">
      <button type="button" role="tab" class="chip" :class="{ on: tab === 'all' }" :aria-selected="tab === 'all'" @click="setTab('all')">全部影片</button>
      <button type="button" role="tab" class="chip" :class="{ on: tab === 'merge' }" :aria-selected="tab === 'merge'" @click="setTab('merge')">
        待确认合并 <span v-if="merges?.pending" class="count mono">{{ merges.pending }}</span>
      </button>
    </div>

    <section v-if="tab === 'merge'" class="mq" aria-label="待确认合并">
      <div class="row between mq-head">
        <p class="faint">
          片名相似但没有被自动合并的影片（繁简不同、错别字、年份差一年、只有豆瓣 ID 相同等）。每次增量采集后自动扫描，也可以立即扫描。
        </p>
        <button type="button" class="btn small" :disabled="scanning" @click="scan">{{ scanning ? '扫描中…' : '立即扫描' }}</button>
      </div>
      <div v-if="!queue.length" class="card blank">
        <p>{{ merges ? '没有待确认的合并。' : '加载中…' }}</p>
      </div>
      <article v-for="i in queue" :key="i.id" class="card mq-item">
        <header class="row between">
          <div class="row">
            <span class="score mono" :class="{ high: i.score >= 0.85 }" :title="'综合相似度：片名 60% + 年份 20% + 导演主演 20%'">{{ Math.round(i.score * 100) }}%</span>
            <span class="reasons">
              <span v-for="r in i.reasons" :key="r" class="badge">{{ r }}</span>
            </span>
          </div>
          <span class="faint small">{{ ago(i.createdAt) }}</span>
        </header>
        <div class="table-wrap">
          <table class="table cmp">
            <thead>
              <tr>
                <th scope="col"><span class="sr-only">字段</span></th>
                <th scope="col">已有 <RouterLink :to="`/v/${i.target.id}`" class="mono faint">#{{ i.target.id }}</RouterLink></th>
                <th scope="col">新采集 <RouterLink :to="`/v/${i.video.id}`" class="mono faint">#{{ i.video.id }}</RouterLink></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="f in FIELDS" :key="f.key" :class="{ diff: differs(i, f.key) }">
                <th scope="row" class="faint">{{ f.label }}</th>
                <td>{{ cell(i.target, f.key) }}</td>
                <td>{{ cell(i.video, f.key) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <footer class="row end wrap">
          <button type="button" class="btn small ghost" @click="skipped.add(i.id)">跳过</button>
          <button type="button" class="btn small ghost" :disabled="busy" @click="resolve(i, 'reject')">不是同一部</button>
          <button type="button" class="btn small" :disabled="busy" title="合并后保留新采集的影片信息" @click="resolve(i, 'merge', 'video')">合并，保留新影片</button>
          <button type="button" class="btn small primary" :disabled="busy" @click="resolve(i, 'merge')">合并到 #{{ i.target.id }}</button>
        </footer>
      </article>
    </section>

    <div v-else class="layout">
      <section class="card list" aria-label="影片列表">
        <div class="table-wrap">
          <table class="table vt">
            <thead>
              <tr>
                <th scope="col" class="c-id">ID</th>
                <th scope="col">片名</th>
                <th scope="col">分类</th>
                <th scope="col" class="c-src" title="合并进来的片源数，多于 1 个时高亮">片源</th>
                <th scope="col" class="c-time">更新</th>
              </tr>
            </thead>
            <tbody>
              <!-- 整行可点；片名按钮留给键盘和读屏 -->
              <tr v-for="v in list?.items ?? []" :key="v.id" :class="{ on: selected?.video.id === v.id }" @click="open(v.id)">
                <td class="mono faint c-id">{{ v.id }}</td>
                <td class="c-title">
                  <button type="button" class="vlink" :aria-pressed="selected?.video.id === v.id" @click.stop="open(v.id)">{{ v.title }}</button>
                  <span class="vmeta faint">
                    <template v-if="v.year">{{ v.year }}</template>
                    <template v-if="v.year && v.latestEp"> · </template>
                    <template v-if="v.latestEp">第 {{ v.latestEp }} 集</template>
                  </span>
                </td>
                <td class="faint">{{ v.category ?? '未分类' }}</td>
                <td class="c-src"><span class="badge mono" :class="{ accent: v.sourceCount > 1 }">{{ v.sourceCount }}</span></td>
                <td class="mono faint c-time">{{ ago(v.updatedAt) }}</td>
              </tr>
              <tr v-if="list && !list.items.length" class="none"><td colspan="5" class="faint">没有找到影片</td></tr>
            </tbody>
          </table>
        </div>
        <PagerNav v-if="list" :page="list.page" :total="list.total" :page-size="list.pageSize" @go="(p) => router.replace({ query: { ...route.query, page: p } })" />
      </section>

      <aside ref="sideEl" class="card side" aria-live="polite">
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

          <h3 class="h3">TMDB</h3>
          <div class="tmdb">
            <template v-if="selected.tmdb && selected.tmdb.status !== 'none'">
              <p class="tmdb-line">
                <span class="badge" :class="selected.tmdb.status === 'manual' ? 'accent' : 'ok'">{{ selected.tmdb.status === 'manual' ? '手动指定' : '自动匹配' }}</span>
                <a v-if="tmdbLink(selected.tmdb)" :href="tmdbLink(selected.tmdb)!" target="_blank" rel="noopener noreferrer">{{ selected.tmdb.title ?? `#${selected.tmdb.id}` }}</a>
                <span v-if="selected.tmdb.rating" class="mono">★ {{ selected.tmdb.rating.toFixed(1) }}</span>
              </p>
              <p v-if="selected.tmdb.syncedAt" class="faint small">同步于 {{ ago(selected.tmdb.syncedAt) }}</p>
            </template>
            <p v-else class="faint small">{{ selected.tmdb ? 'TMDB 上没有找到匹配的条目' : '还没有匹配（配置 TMDB 后由后台任务自动补全）' }}</p>
            <div class="row wrap">
              <button type="button" class="btn small ghost" :disabled="busy" @click="tmdbAction('rematch')">重新匹配</button>
              <button type="button" class="btn small ghost" :disabled="busy" @click="tmdbForm.open = !tmdbForm.open">手动指定</button>
              <button v-if="selected.tmdb?.status !== 'none'" type="button" class="btn small ghost" :disabled="busy" @click="tmdbAction('none')">取消关联</button>
            </div>
            <form v-if="tmdbForm.open" class="tmdb-form" @submit.prevent="tmdbAction('manual')">
              <label class="field">类型
                <select v-model="tmdbForm.type" class="input">
                  <option value="tv">剧集</option>
                  <option value="movie">电影</option>
                </select>
              </label>
              <label class="field">TMDB ID<input v-model.number="tmdbForm.id" class="input mono" type="number" min="1" required /></label>
              <label v-if="tmdbForm.type === 'tv'" class="field">第几季<input v-model.number="tmdbForm.season" class="input mono" type="number" min="0" max="100" /></label>
              <button type="submit" class="btn small primary" :disabled="busy">保存</button>
            </form>
            <p v-if="tmdbError" class="error-box" role="alert">{{ tmdbError }}</p>
          </div>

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
        <div v-else class="empty-side">
          <h2 class="es-title">选择一部影片</h2>
          <p class="faint">点左侧任意一行，在这里查看它的片源和 TMDB 关联，或者拆分、合并。</p>
          <dl class="es-stats">
            <div>
              <dt>{{ route.query.q ? '搜索结果' : '影片总数' }}</dt>
              <dd class="mono">{{ list ? list.total.toLocaleString() : '—' }}</dd>
            </div>
            <div>
              <dt title="这一页里合并了多个片源的影片">本页多片源</dt>
              <dd class="mono">{{ multiOnPage }}</dd>
            </div>
            <div>
              <dt>待确认合并</dt>
              <dd class="mono" :class="{ hot: merges?.pending }">{{ merges?.pending ?? '—' }}</dd>
            </div>
          </dl>
          <button v-if="merges?.pending" type="button" class="btn small" @click="setTab('merge')">去确认 {{ merges.pending }} 条合并</button>
        </div>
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
.list { padding: 4px 0 8px; overflow: hidden; }
.vt td { padding: 7px 10px; }
.vt th:first-child, .vt td:first-child { padding-left: 16px; }
.vt th:last-child, .vt td:last-child { padding-right: 16px; }
.vt tbody tr:not(.none) { cursor: pointer; }
.vt tbody tr:not(.none):hover td { background: rgb(255 255 255 / 0.025); }
.vt tr.on td { background: var(--surface-2); }
.vt tr.on td:first-child { box-shadow: inset 3px 0 0 var(--accent); }
.c-id { width: 64px; }
.c-src { width: 56px; text-align: center; }
.c-time { width: 110px; white-space: nowrap; }
.c-title { min-width: 0; }
.vlink { background: none; border: 0; padding: 2px 0; color: var(--text); font: inherit; font-weight: 500; cursor: pointer; text-align: left; }
.vlink:hover, tr.on .vlink { color: var(--accent); }
.vmeta { margin-left: 8px; font-size: 12px; white-space: nowrap; }
/* 详情跟着列表滚动时吸顶；内容比屏幕高时自己滚 */
.side { padding: 18px; position: sticky; top: 76px; display: grid; gap: 12px; max-height: calc(100vh - 92px); overflow-y: auto; overscroll-behavior: contain; }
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
.empty-side { display: grid; gap: 12px; font-size: 14px; justify-items: start; }
.empty-side p { margin: 0; }
.es-title { margin: 0; font-size: 17px; }
.es-stats { width: 100%; margin: 0; display: grid; grid-template-columns: repeat(3, 1fr); border-top: 1px solid var(--line); padding-top: 12px; }
.es-stats div { display: grid; gap: 2px; }
.es-stats dt { font-size: 12px; color: var(--text-3); }
.es-stats dd { margin: 0; font-size: 20px; font-weight: 600; }
.es-stats dd.hot { color: var(--accent); }
.vtabs { display: flex; gap: 4px; margin-bottom: 16px; }
.count { margin-left: 6px; padding: 0 6px; border-radius: 999px; background: var(--accent); color: var(--accent-ink); font-size: 11px; font-weight: 700; line-height: 18px; }
.mq { display: grid; gap: 14px; }
.mq-head p { margin: 0; font-size: 14px; max-width: 760px; }
.blank { padding: 20px; }
.blank p { margin: 0; }
.mq-item { padding: 14px 16px; display: grid; gap: 10px; }
.score { min-width: 48px; padding: 2px 8px; border-radius: 6px; background: var(--surface-2); text-align: center; font-weight: 700; color: var(--warn); }
.score.high { color: var(--ok); }
.reasons { display: flex; flex-wrap: wrap; gap: 4px; }
.cmp th[scope='row'] { width: 80px; font-weight: 400; }
.cmp td { width: 45%; }
.cmp tr.diff td { color: var(--warn); }
.row.between { justify-content: space-between; }
.row.wrap { flex-wrap: wrap; gap: 6px; }
.tmdb { display: grid; gap: 8px; font-size: 14px; }
.tmdb p { margin: 0; }
.tmdb-line { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.tmdb-form { display: grid; grid-template-columns: 90px 1fr 80px auto; gap: 8px; align-items: end; }
.field { display: grid; gap: 4px; font-size: 12px; color: var(--text-2); }
@media (max-width: 560px) {
  .tmdb-form { grid-template-columns: 1fr 1fr; }
}
@media (max-width: 960px) {
  .layout { grid-template-columns: 1fr; }
  .side { position: static; max-height: none; }
}
</style>
