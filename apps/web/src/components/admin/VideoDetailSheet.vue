<script setup lang="ts">
import type { AdminVideoDetail } from '@vodhub/shared';
import { ref, watch } from 'vue';
import { api } from '../../api.ts';
import AdminSheet from './AdminSheet.vue';

const props = defineProps<{
  video: AdminVideoDetail | null;
}>();

const emit = defineEmits<{
  close: [];
  updated: [videoId: number];
  flash: [msg: string];
}>();

const busy = ref(false);
const splitConfirmId = ref<number | null>(null);
const tmdbError = ref('');
const mergeId = ref<number | null>(null);
const mergePreview = ref<AdminVideoDetail | null>(null);
const mergeError = ref('');

watch(
  () => props.video?.video.id,
  () => {
    splitConfirmId.value = null;
    tmdbError.value = '';
    mergeId.value = null;
    mergePreview.value = null;
    mergeError.value = '';
  },
);

const ago = (iso: string) =>
  new Date(iso).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

const tmdbLink = (t: NonNullable<AdminVideoDetail['tmdb']>) =>
  t.id
    ? `https://www.themoviedb.org/${t.type}/${t.id}${t.type === 'tv' && t.season ? `/season/${t.season}` : ''}`
    : null;

async function confirmSplit(vsId: number) {
  const v = props.video;
  if (!v) return;
  busy.value = true;
  try {
    const { videoId } = await api.admin.splitSource(vsId);
    splitConfirmId.value = null;
    emit('flash', `已拆分为新影片 #${videoId}`);
    emit('updated', v.video.id);
  } catch (e) {
    emit('flash', (e as Error).message);
  } finally {
    busy.value = false;
  }
}

async function tmdbAction(action: 'rematch' | 'none') {
  const v = props.video;
  if (!v) return;
  tmdbError.value = '';
  busy.value = true;
  try {
    const r = await api.admin.videoTmdb(v.video.id, { action });
    const msg =
      action === 'none'
        ? '已取消 TMDB 关联'
        : r.tmdb?.status === 'none'
          ? 'TMDB 上未找到匹配条目'
          : `已重新匹配 TMDB：${r.tmdb?.title ?? ''}`;
    emit('flash', msg);
    emit('updated', v.video.id);
  } catch (e) {
    tmdbError.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}

async function previewMerge() {
  mergeError.value = '';
  mergePreview.value = null;
  const id = Number(mergeId.value);
  if (!id || !props.video) return;
  if (id === props.video.video.id) {
    mergeError.value = '不能和自己合并';
    return;
  }
  try {
    mergePreview.value = await api.admin.video(id);
  } catch (e) {
    mergeError.value = (e as Error).message;
  }
}

async function doMerge() {
  if (!props.video || !mergePreview.value) return;
  busy.value = true;
  try {
    const from = mergePreview.value.video;
    await api.admin.mergeVideo(props.video.video.id, from.id);
    mergeId.value = null;
    mergePreview.value = null;
    emit('flash', `已将 #${from.id}「${from.title}」合并进来`);
    emit('updated', props.video.video.id);
  } catch (e) {
    mergeError.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AdminSheet
    :open="!!video"
    :title="video?.video.title ?? ''"
    :subtitle="
      video
        ? `#${video.video.id} · ${video.video.year ?? '年份未知'} · ${video.video.category ?? '未分类'}${video.video.latestEp ? ` · 更新至第 ${video.video.latestEp} 集` : ''}`
        : ''
    "
    :width="580"
    @close="emit('close')"
  >
    <template v-if="video">
      <p v-if="video.video.aliases.length" class="faint alias-line">别名：{{ video.video.aliases.join('、') }}</p>

      <!-- 片源列表与内联拆分确认 -->
      <section class="sec">
        <div class="sec-h">
          <h3>片源 <span class="cnt">{{ video.sources.length }}</span></h3>
        </div>
        <ul class="src-rows">
          <li v-for="s in video.sources" :key="s.id" class="src-item">
            <div class="src-main">
              <div class="src-grow">
                <span class="src-t">{{ s.sourceName }} <span class="faint">{{ s.remoteTitle }}</span></span>
                <span class="src-d mono">远端 #{{ s.remoteVodId }} · {{ s.lines }} 线路 · {{ s.episodes }} 集<template v-if="s.remarks"> · {{ s.remarks }}</template></span>
              </div>
              <button
                type="button"
                class="btn small ghost"
                :disabled="busy || video.sources.length < 2"
                :title="video.sources.length < 2 ? '只有一个片源，无法拆分' : '拆分为独立影片'"
                @click="splitConfirmId = splitConfirmId === s.id ? null : s.id"
              >
                拆分
              </button>
            </div>
            <div v-if="splitConfirmId === s.id" class="inline-confirm warn" role="alert">
              <span class="ic-text">确定将「{{ s.sourceName }} / {{ s.remoteTitle }}」拆成独立影片？之后采集不会再自动并回。</span>
              <div class="ic-acts">
                <button type="button" class="btn small ghost" @click="splitConfirmId = null">取消</button>
                <button type="button" class="btn small primary" :disabled="busy" @click="confirmSplit(s.id)">确认拆分</button>
              </div>
            </div>
          </li>
        </ul>
      </section>

      <!-- TMDB 自动匹配状态（已移除手动指定表单） -->
      <section class="sec">
        <div class="sec-h">
          <h3>TMDB 自动匹配</h3>
        </div>
        <div class="tmdb-box">
          <template v-if="video.tmdb && video.tmdb.status !== 'none'">
            <div class="tmdb-row">
              <span class="badge ok">已匹配</span>
              <a v-if="tmdbLink(video.tmdb)" :href="tmdbLink(video.tmdb)!" target="_blank" rel="noopener noreferrer" class="link">
                {{ video.tmdb.title ?? `#${video.tmdb.id}` }}
              </a>
              <span v-if="video.tmdb.rating" class="mono">★ {{ video.tmdb.rating.toFixed(1) }}</span>
              <span v-if="video.tmdb.syncedAt" class="faint mono sync-t">{{ ago(video.tmdb.syncedAt) }}</span>
            </div>
          </template>
          <p v-else class="faint" style="margin: 0; font-size: 13px">
            {{ video.tmdb ? 'TMDB 上暂未匹配到条目' : '尚未匹配（配置 TMDB 后由后台定时补全）' }}
          </p>
          <div class="row">
            <button type="button" class="btn small ghost" :disabled="busy" @click="tmdbAction('rematch')">重新匹配</button>
            <button v-if="video.tmdb && video.tmdb.status !== 'none'" type="button" class="btn small ghost danger" :disabled="busy" @click="tmdbAction('none')">
              取消关联
            </button>
          </div>
          <p v-if="tmdbError" class="error-box" role="alert">{{ tmdbError }}</p>
        </div>
      </section>

      <!-- 手动并入另一部影片 -->
      <section class="sec">
        <div class="sec-h">
          <h3>并入另一部影片</h3>
        </div>
        <form class="merge-form" @submit.prevent="previewMerge">
          <label class="sr-only" for="merge-vid">要并入的影片 ID</label>
          <input id="merge-vid" v-model.number="mergeId" class="input sm mono" type="number" min="1" placeholder="输入另一部影片的 ID" />
          <button type="submit" class="btn small">预览</button>
        </form>
        <p v-if="mergeError" class="error-box" role="alert">{{ mergeError }}</p>
        <div v-if="mergePreview" class="inline-confirm warn">
          <span class="ic-text">
            将 <b>#{{ mergePreview.video.id }} {{ mergePreview.video.title }}</b>（{{ mergePreview.video.year ?? '年份未知' }}，{{ mergePreview.sources.length }} 个片源）并入当前影片；片源与观看记录会合并过来，原影片删除。
          </span>
          <div class="ic-acts">
            <button type="button" class="btn small ghost" @click="mergePreview = null">取消</button>
            <button type="button" class="btn small primary" :disabled="busy" @click="doMerge">确认合并</button>
          </div>
        </div>
      </section>
    </template>

    <template v-if="video" #footer>
      <RouterLink :to="`/v/${video.video.id}`" class="btn small ghost">前台查看 →</RouterLink>
      <button type="button" class="btn small ghost" @click="emit('close')">关闭</button>
    </template>
  </AdminSheet>
</template>

<style scoped>
.alias-line { margin: -4px 0 0; font-size: 12.5px; }
.sec { display: grid; gap: 10px; }
.sec-h h3 { margin: 0; font-size: 13.5px; font-weight: 600; color: var(--text-2); display: flex; align-items: center; gap: 7px; }
.cnt { font-family: var(--mono); font-size: 11.5px; padding: 0 7px; border-radius: 999px; background: var(--surface-2); color: var(--text-2); }

.src-rows { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.src-item {
  display: grid;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
}
.src-main { display: flex; align-items: center; gap: 10px; }
.src-grow { flex: 1; min-width: 0; display: grid; gap: 2px; }
.src-t { font-size: 13.5px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.src-d { font-size: 12px; color: var(--text-3); overflow-wrap: anywhere; }

.tmdb-box {
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  border-radius: var(--radius);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
}
.tmdb-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 13.5px; }
.sync-t { font-size: 11.5px; margin-left: auto; }

.merge-form { display: flex; gap: 8px; }
.merge-form .input { flex: 1; }
</style>
