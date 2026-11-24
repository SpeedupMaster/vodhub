<script setup lang="ts">
import type { AdminVideoDetail, AdminVideoRow, MergeCandidateItem, MergeCandidateList, MergeSide, Paged } from '@vodhub/shared';
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../../api.ts';
import { refreshAdminStatus } from '../../lib/adminStatus.ts';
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
// 从命令面板搜索时页面不会重新挂载，搜索框要跟着地址栏变
watch(
  () => route.query.q,
  (v) => (q.value = typeof v === 'string' ? v : ''),
);
onMounted(() => {
  window.addEventListener('keydown', onMergeKey);
  return Promise.all([loadList(), loadMerges()]);
});
onBeforeUnmount(() => {
  clearTimeout(toastTimer);
  window.removeEventListener('keydown', onMergeKey);
});

const multiList = computed(() => list.value?.items.filter((v) => v.sourceCount > 1) ?? []);
const multiOnPage = computed(() => multiList.value.length);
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
const setTab = (t: 'all' | 'merge') => router.replace({ query: t === 'merge' ? { tab: 'merge' } : { q: route.query.q || undefined } });
const merges = ref<MergeCandidateList | null>(null);
const skipped = ref(new Set<number>());
const scanning = ref(false);
const queue = computed(() => merges.value?.items.filter((i) => !skipped.value.has(i.id)) ?? []);
/** 当前在右边对比的那一条；处理掉或跳过后自动落到下一条 */
const curMergeId = ref<number | null>(null);
const curMerge = computed(() => queue.value.find((i) => i.id === curMergeId.value) ?? queue.value[0] ?? null);
function skip(i: MergeCandidateItem) {
  const idx = queue.value.findIndex((x) => x.id === i.id);
  skipped.value.add(i.id);
  curMergeId.value = queue.value[idx]?.id ?? queue.value[0]?.id ?? null;
}
/** 待确认合并的快捷键：J 跳过、N 不是同一部、S 合并保留新影片、M 合并到已有 */
function onMergeKey(e: KeyboardEvent) {
  if (tab.value !== 'merge' || busy.value || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target as HTMLElement | null;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  const i = curMerge.value;
  if (!i) return;
  const k = e.key.toLowerCase();
  if (k === 'j') skip(i);
  else if (k === 'n') void resolve(i, 'reject');
  else if (k === 's') void resolve(i, 'merge', 'video');
  else if (k === 'm') void resolve(i, 'merge');
  else return;
  e.preventDefault();
}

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
    await Promise.all([loadMerges(), refreshAdminStatus()]);
  } catch (e) {
    flash((e as Error).message);
  } finally {
    scanning.value = false;
  }
}
async function resolve(item: MergeCandidateItem, action: 'merge' | 'reject', keep: 'target' | 'video' = 'target') {
  busy.value = true;
  const idx = queue.value.findIndex((x) => x.id === item.id);
  try {
    await api.admin.resolveMerge(item.id, action, keep);
    if (action === 'merge') {
      const [kept, gone] = keep === 'target' ? [item.target, item.video] : [item.video, item.target];
      flash(`已把「${gone.title}」并入 #${kept.id}「${kept.title}」`);
    } else flash('已标记为不是同一部，以后不再提示');
    await Promise.all([loadMerges(), loadList(), refreshAdminStatus()]);
    curMergeId.value = queue.value[idx]?.id ?? queue.value[0]?.id ?? null;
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
  <div class="a-page" :class="{ fit: tab === 'all' }">
    <div class="a-head">
      <div>
        <h1>影片与合并</h1>
        <p class="a-sub">采集时同名同年份的影片会自动合并；自动合并错了可以在这里拆分，漏合并的可以手动合并。</p>
      </div>
      <form class="search" role="search" @submit.prevent="search">
        <label class="sr-only" for="vq">搜索影片</label>
        <input id="vq" v-model="q" class="input" type="search" placeholder="片名、拼音首字母或影片 ID" />
        <button type="submit" class="btn">搜索</button>
      </form>
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="toast" class="a-toast" role="status">{{ toast }}</p>

    <div class="utabs" role="tablist" aria-label="影片管理">
      <button type="button" role="tab" class="utab" :class="{ on: tab === 'all' }" :aria-selected="tab === 'all'" @click="setTab('all')">
        全部影片 <span v-if="list" class="count">{{ list.total.toLocaleString() }}</span>
      </button>
      <button type="button" role="tab" class="utab" :class="{ on: tab === 'merge' }" :aria-selected="tab === 'merge'" @click="setTab('merge')">
        待确认合并 <span v-if="merges?.pending" class="count hot">{{ merges.pending }}</span>
      </button>
    </div>

    <!-- 待确认合并：左边队列，右边逐字段对比 -->
    <template v-if="tab === 'merge'">
      <div class="mq-intro">
        <p class="faint">片名相似但没有被自动合并的影片（繁简不同、错别字、年份差一年、只有豆瓣 ID 相同等）。每次增量采集后自动扫描。</p>
        <button type="button" class="btn small" :disabled="scanning" @click="scan">{{ scanning ? '扫描中…' : '立即扫描' }}</button>
      </div>
      <div v-if="!queue.length" class="panel panel-b blank">
        <p>{{ merges ? '没有待确认的合并。' : '加载中…' }}</p>
      </div>
      <div v-else class="cols">
        <section class="panel col-side mq-list" aria-labelledby="mq-title">
          <div class="panel-h">
            <h2 id="mq-title">队列 <span class="count">{{ queue.length }}</span></h2>
            <span v-if="skipped.size" class="hint">已跳过 {{ skipped.size }}</span>
          </div>
          <ul class="lrows">
            <li v-for="i in queue" :key="i.id">
              <button type="button" class="mq-row" :class="{ on: curMerge?.id === i.id }" :aria-current="curMerge?.id === i.id ? 'true' : undefined" @click="curMergeId = i.id">
                <span class="score mono" :class="{ high: i.score >= 0.85 }">{{ Math.round(i.score * 100) }}</span>
                <span class="grow">
                  <span class="t">{{ i.target.title }} <span class="faint">↔</span> {{ i.video.title }}</span>
                  <span class="d">{{ i.reasons.join(' · ') || '片名相似' }} · {{ ago(i.createdAt) }}</span>
                </span>
              </button>
            </li>
          </ul>
        </section>

        <section v-if="curMerge" class="panel col-main cmp-panel" aria-labelledby="cmp-title">
          <div class="panel-h">
            <h2 id="cmp-title">
              相似度 <span class="score mono" :class="{ high: curMerge.score >= 0.85 }" title="综合相似度：片名 60% + 年份 20% + 导演主演 20%">{{ Math.round(curMerge.score * 100) }}%</span>
            </h2>
            <span class="reasons">
              <span v-for="r in curMerge.reasons" :key="r" class="badge line">{{ r }}</span>
            </span>
          </div>
          <div class="table-wrap">
            <table class="table cmp">
              <thead>
                <tr>
                  <th scope="col"><span class="sr-only">字段</span></th>
                  <th scope="col">已有 <RouterLink :to="`/v/${curMerge.target.id}`" class="mono faint">#{{ curMerge.target.id }}</RouterLink></th>
                  <th scope="col">新采集 <RouterLink :to="`/v/${curMerge.video.id}`" class="mono faint">#{{ curMerge.video.id }}</RouterLink></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="f in FIELDS" :key="f.key" :class="{ diff: differs(curMerge, f.key) }">
                  <th scope="row">{{ f.label }}</th>
                  <td>{{ cell(curMerge.target, f.key) }}</td>
                  <td>{{ cell(curMerge.video, f.key) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div class="cmp-foot">
            <span class="faint diff-note"><i class="sw" aria-hidden="true"></i>黄色是两边不一样的字段</span>
            <div class="a-actions">
              <button type="button" class="btn small ghost" @click="skip(curMerge)">跳过 <kbd>J</kbd></button>
              <button type="button" class="btn small ghost" :disabled="busy" @click="resolve(curMerge, 'reject')">不是同一部 <kbd>N</kbd></button>
              <button type="button" class="btn small" :disabled="busy" title="合并后保留新采集的影片信息" @click="resolve(curMerge, 'merge', 'video')">合并，保留新信息 <kbd>S</kbd></button>
              <button type="button" class="btn small primary" :disabled="busy" @click="resolve(curMerge, 'merge')">合并到 #{{ curMerge.target.id }} <kbd>M</kbd></button>
            </div>
          </div>
        </section>
      </div>
    </template>

    <!-- 全部影片 -->
    <div v-else class="cols vid-cols">
      <section class="panel col-main list" aria-label="影片列表">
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
                <td class="faint c-cat">{{ v.category ?? '未分类' }}</td>
                <td class="c-src"><span class="badge mono" :class="v.sourceCount > 1 ? 'accent' : 'line'">{{ v.sourceCount }}</span></td>
                <td class="mono faint c-time">{{ ago(v.updatedAt) }}</td>
              </tr>
              <tr v-if="list && !list.items.length" class="none"><td colspan="5" class="faint">没有找到影片</td></tr>
            </tbody>
          </table>
        </div>
        <PagerNav v-if="list" class="pager" :page="list.page" :total="list.total" :page-size="list.pageSize" @go="(p) => router.replace({ query: { ...route.query, page: p } })" />
      </section>

      <aside ref="sideEl" class="panel col-side side" aria-live="polite">
        <template v-if="selected">
          <div class="side-head">
            <div>
              <span class="mono faint">#{{ selected.video.id }}</span>
              <h2>{{ selected.video.title }}</h2>
              <p class="faint meta">
                {{ selected.video.year ?? '年份未知' }} · {{ selected.video.category ?? '未分类' }}
                <template v-if="selected.video.latestEp"> · 更新到第 {{ selected.video.latestEp }} 集</template>
              </p>
              <p v-if="selected.video.aliases.length" class="faint meta">别名：{{ selected.video.aliases.join('、') }}</p>
            </div>
            <RouterLink :to="`/v/${selected.video.id}`" class="btn small ghost">前台查看</RouterLink>
          </div>

          <h3 class="h3">片源 <span class="count">{{ selected.sources.length }}</span></h3>
          <ul class="lrows">
            <li v-for="s in selected.sources" :key="s.id" class="lrow">
              <div class="grow">
                <span class="t">{{ s.sourceName }} <span class="faint">{{ s.remoteTitle }}</span></span>
                <span class="d mono">远端 ID {{ s.remoteVodId }} · {{ s.lines }} 条线路 · {{ s.episodes }} 集<template v-if="s.remarks"> · {{ s.remarks }}</template></span>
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

          <template v-if="multiList.length">
            <h3 class="h3">本页合并了多个片源的影片 <span class="count">{{ multiList.length }}</span></h3>
            <p class="faint small es-note">自动合并最容易出错的就是这些，点一下核对片源是不是同一部。</p>
            <ul class="es-list">
              <li v-for="v in multiList" :key="v.id">
                <button type="button" class="es-row" @click="open(v.id)">
                  <span class="grow">
                    <span class="t">{{ v.title }}</span>
                    <span class="d">{{ [v.year, v.category ?? '未分类'].filter(Boolean).join(' · ') }}</span>
                  </span>
                  <span class="badge mono accent" :title="`${v.sourceCount} 个片源`">{{ v.sourceCount }}</span>
                </button>
              </li>
            </ul>
          </template>

          <h3 class="h3">可以在这里做的事</h3>
          <ul class="lrows es-help">
            <li class="lrow"><div class="grow"><span class="t">拆分</span><span class="d">两个不同的片被错误合到一起时，把其中一个片源拆成独立影片</span></div></li>
            <li class="lrow"><div class="grow"><span class="t">手动合并</span><span class="d">同一部片没被自动合并时，输入另一部的影片 ID 并进来</span></div></li>
            <li class="lrow"><div class="grow"><span class="t">TMDB 关联</span><span class="d">匹配错了可以重新匹配，或者手动填 TMDB ID</span></div></li>
          </ul>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.search { display: flex; gap: 8px; flex: 0 1 380px; }
.search .input { flex: 1; }
.count.hot { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); font-weight: 700; }
.small { font-size: 12px; }
.row.end { justify-content: flex-end; }
.row.wrap { flex-wrap: wrap; gap: 6px; }
.field { display: grid; gap: 4px; font-size: 12px; color: var(--text-2); }

/* 影片列表 */
.list { overflow: hidden; }
.vt td { padding: 8px 10px; }
.vt th:first-child, .vt td:first-child { padding-left: 18px; }
.vt th:last-child, .vt td:last-child { padding-right: 18px; }
.vt tbody tr:not(.none) { cursor: pointer; }
.vt tbody tr:not(.none):hover td { background: rgb(244 239 230 / 0.03); }
.vt tr.on td { background: rgb(242 166 59 / 0.06); }
.vt tr.on td:first-child { box-shadow: inset 3px 0 0 var(--accent); }
.c-id { width: 64px; }
.c-src { width: 56px; text-align: center; }
.c-time { width: 110px; white-space: nowrap; }
.c-cat { white-space: nowrap; }
.c-title { min-width: 0; }
.vlink { background: none; border: 0; padding: 2px 0; color: var(--text); font: inherit; font-weight: 500; cursor: pointer; text-align: left; }
.vlink:hover, tr.on .vlink { color: var(--accent); }
.vmeta { margin-left: 8px; font-size: 12px; white-space: nowrap; }
.pager { margin: 0; padding: 14px 18px; border-top: 1px solid var(--line-soft); }

/* 详情：跟着列表滚动时吸顶，内容比屏幕高时自己滚 */
.side { padding: 18px; position: sticky; top: 72px; display: grid; gap: 12px; max-height: calc(100vh - 88px); overflow-y: auto; overscroll-behavior: contain; }
.side-head { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; }
.side-head h2 { margin: 2px 0 4px; font-size: 20px; }
.meta { margin: 0; font-size: 13px; }
.h3 { margin: 6px 0 0; font-size: 13px; font-weight: 600; color: var(--text-2); display: flex; align-items: center; gap: 8px; }
.merge { display: flex; gap: 8px; }
.merge .input { flex: 1; }
.preview { padding: 12px; border-radius: 10px; border: 1px solid var(--line); font-size: 14px; display: grid; gap: 10px; }
.preview p { margin: 0; }
.tmdb { display: grid; gap: 8px; font-size: 14px; }
.tmdb p { margin: 0; }
.tmdb-line { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.tmdb-form { display: grid; grid-template-columns: 90px 1fr 80px auto; gap: 8px; align-items: end; }
.empty-side { display: grid; gap: 12px; font-size: 14px; justify-items: start; }
.empty-side p { margin: 0; }
.es-title { margin: 0; font-size: 17px; }
.es-stats { width: 100%; margin: 0; display: grid; grid-template-columns: repeat(3, 1fr); border-top: 1px solid var(--line-soft); padding-top: 12px; }
.es-stats div { display: grid; gap: 2px; }
.es-stats dt { font-size: 12px; color: var(--text-3); }
.es-stats dd { margin: 0; font-size: 20px; font-weight: 600; }
.es-stats dd.hot { color: var(--accent); }
.empty-side > .h3 { margin-top: 10px; }
.es-note { margin: -6px 0 0; }
.es-list { list-style: none; margin: 0; padding: 0; width: 100%; display: grid; gap: 2px; }
.es-row { width: 100%; display: flex; align-items: center; gap: 12px; padding: 7px 10px; border: 0; border-radius: 8px; background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
.es-row:hover { background: var(--surface-2); }
.es-row:hover .t { color: var(--accent); }
.es-row .grow { flex: 1 1 auto; min-width: 0; display: grid; line-height: 1.4; }
.es-row .t { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.es-row .d { font-size: 12px; color: var(--text-3); }
.es-help { width: 100%; }
.es-help .d { white-space: normal; }

/* 宽屏：整页刚好一屏高，列表和详情各自在面板里滚动，翻页条一直看得见 */
@media (min-width: 1240px) {
  .a-page.fit { height: calc(100dvh - 52px); min-height: 640px; padding-bottom: 24px; display: flex; flex-direction: column; }
  .vid-cols { flex: 1 1 0; min-height: 0; align-items: stretch; flex-wrap: nowrap; }
  .vid-cols > .list { display: flex; flex-direction: column; }
  .vid-cols > .list .table-wrap { flex: 1 1 0; min-height: 0; overflow: auto; overscroll-behavior: contain; }
  .vid-cols .vt thead th { position: sticky; top: 0; z-index: 1; background: var(--surface); }
  .vid-cols > .side { position: static; max-height: none; align-content: start; }
}

/* 待确认合并 */
.mq-intro { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.mq-intro p { margin: 0; font-size: 13px; max-width: 760px; }
.blank p { margin: 0; }
.mq-list { align-self: stretch; max-height: calc(100vh - 220px); display: flex; flex-direction: column; }
.mq-list .lrows { overflow-y: auto; padding: 6px; }
.mq-list .lrows > li { border-top: 0; }
.mq-row { width: 100%; display: flex; align-items: center; gap: 12px; padding: 8px 10px; border: 0; border-radius: 8px; background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
.mq-row:hover { background: var(--surface-2); }
.mq-row.on { background: #1d1a16; box-shadow: inset 3px 0 0 var(--accent); }
.mq-row .grow { flex: 1 1 auto; min-width: 0; display: grid; line-height: 1.4; }
.mq-row .t { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mq-row .d { font-size: 12px; color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.score { flex: none; min-width: 40px; padding: 1px 8px; border-radius: 6px; background: var(--tint-warn); text-align: center; font-weight: 700; font-size: 13px; color: var(--warn); }
.score.high { background: var(--tint-ok); color: var(--ok-text); }
.reasons { display: flex; flex-wrap: wrap; gap: 4px; }
.cmp th[scope='row'] { width: 80px; font-weight: 400; color: var(--text-3); }
.cmp th:first-child, .cmp td:first-child { padding-left: 18px; }
.cmp td { width: 45%; }
.cmp tr.diff td { color: var(--warn); background: rgb(243 211 92 / 0.04); }
.cmp-foot { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; padding: 14px 18px; border-top: 1px solid var(--line-soft); }
.diff-note { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; }
.sw { width: 10px; height: 10px; border-radius: 2px; background: var(--warn); }
.cmp-foot .btn kbd { margin-left: 4px; }

@media (max-width: 560px) {
  .tmdb-form { grid-template-columns: 1fr 1fr; }
  .cmp-foot kbd { display: none; }
}
@media (max-width: 960px) {
  .side { position: static; max-height: none; }
  .mq-list { max-height: 320px; }
}
</style>
