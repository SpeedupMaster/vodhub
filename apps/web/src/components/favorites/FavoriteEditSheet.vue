<script setup lang="ts">
import type { FavoriteFolder, FavoriteItem } from '@vodhub/shared';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = defineProps<{
  item: FavoriteItem | null;
  folders: FavoriteFolder[];
  saving?: boolean;
  followBusy?: boolean;
  folderBusy?: boolean;
  error?: string;
}>();

const emit = defineEmits<{
  close: [];
  save: [patch: { folderId: number | null; note: string }];
  createFolder: [name: string];
  toggleFollow: [];
  remove: [];
}>();

const folderId = ref<number | null>(null);
const note = ref('');
const addingFolder = ref(false);
const newFolderName = ref('');

watch(
  () => props.item,
  (it) => {
    if (!it) return;
    folderId.value = it.folderId;
    note.value = it.note;
    addingFolder.value = false;
    newFolderName.value = '';
  },
  { immediate: true },
);

watch(
  () => props.folders.length,
  (nextLen, prevLen) => {
    if (addingFolder.value && nextLen > prevLen) {
      const latest = props.folders[props.folders.length - 1];
      if (latest) folderId.value = latest.id;
      addingFolder.value = false;
      newFolderName.value = '';
    }
  },
);

function submitNewFolder() {
  const name = newFolderName.value.trim();
  if (!name) return;
  emit('createFolder', name);
}

function submitSave() {
  emit('save', { folderId: folderId.value, note: note.value.trim() });
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && props.item) emit('close');
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <Teleport to="body">
    <div v-if="item" class="fs-backdrop" @click.self="emit('close')">
      <section class="fs-sheet" role="dialog" aria-modal="true" :aria-label="`${item.video.title} 片单与备注设置`">
        <div class="grabber" aria-hidden="true" />
        <div class="fs-head">
          <div class="fs-title-wrap">
            <h2 class="title-serif">《{{ item.video.title }}》</h2>
            <p class="fs-sub">管理所属片单、个人观影备注与追剧状态</p>
          </div>
          <button type="button" class="btn ghost small" aria-label="关闭" @click="emit('close')">✕</button>
        </div>

        <div class="fs-section">
          <div class="fs-label-row">
            <span class="fs-label">所属片单</span>
            <button type="button" class="fs-link" @click="addingFolder = !addingFolder">
              {{ addingFolder ? '取消新建' : '+ 新建片单' }}
            </button>
          </div>
          <div class="fs-chips" role="group" aria-label="选择片单">
            <button type="button" class="chip" :class="{ on: folderId === null }" @click="folderId = null">未分组</button>
            <button
              v-for="f in folders"
              :key="f.id"
              type="button"
              class="chip"
              :class="{ on: folderId === f.id }"
              @click="folderId = f.id"
            >
              {{ f.name }}
            </button>
          </div>
          <form v-if="addingFolder" class="fs-inline-add" @submit.prevent="submitNewFolder">
            <input
              v-model="newFolderName"
              class="input"
              maxlength="20"
              placeholder="输入新片单名称（最多 20 字）"
              :disabled="folderBusy"
            />
            <button type="submit" class="btn small primary" :disabled="folderBusy || !newFolderName.trim()">创建</button>
          </form>
        </div>

        <label class="fs-section">
          <div class="fs-label-row">
            <span class="fs-label">观影备注</span>
            <span class="mono fs-count">{{ note.trim().length }} / 200</span>
          </div>
          <textarea
            v-model="note"
            class="input fs-textarea"
            rows="3"
            maxlength="200"
            placeholder="写点想看理由、推荐人或重温标记，例如：朋友力荐、等完结一口气看"
          />
        </label>

        <div class="fs-switch-row">
          <div>
            <div class="fs-sw-title">加入追剧提醒</div>
            <div class="fs-sw-sub">收藏不发提醒；开启后会在出新集时推送通知</div>
          </div>
          <button
            type="button"
            class="toggle-pill"
            role="switch"
            :aria-checked="item.following"
            :disabled="followBusy"
            :aria-label="`${item.video.title} 追剧提醒`"
            @click="emit('toggleFollow')"
          >
            <span class="toggle-knob" />
          </button>
        </div>

        <p v-if="error" class="fs-err" role="alert">{{ error }}</p>

        <div class="fs-ops">
          <button type="button" class="btn ghost danger" :disabled="saving" @click="emit('remove')">取消收藏</button>
          <span class="grow" />
          <button type="button" class="btn ghost" :disabled="saving" @click="emit('close')">取消</button>
          <button type="button" class="btn primary" :disabled="saving" @click="submitSave">
            {{ saving ? '保存中…' : '保存修改' }}
          </button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.fs-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgb(var(--bg-rgb) / 0.72);
  backdrop-filter: blur(6px);
  display: grid;
  place-items: center;
  padding: 20px;
}
.fs-sheet {
  width: min(450px, 100%);
  border-radius: var(--r-lg);
  background: var(--surface);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shadow-lg), var(--rim);
  padding: 20px 22px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-height: 86vh;
  overflow-y: auto;
}
.grabber {
  display: none;
  width: 38px;
  height: 4px;
  border-radius: 99px;
  background: var(--line-strong);
  margin: 0 auto 2px;
}
.fs-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.fs-title-wrap { min-width: 0; }
.fs-title-wrap h2 { margin: 0; font-size: 18px; line-height: 1.3; }
.fs-sub { margin: 3px 0 0; font-size: 12.5px; color: var(--text-3); }

.fs-section { display: grid; gap: 8px; }
.fs-label-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.fs-label { font-size: 13px; font-weight: 600; color: var(--text-2); }
.fs-count { font-size: 12px; color: var(--text-3); }
.fs-link {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--accent-text);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.fs-link:hover { color: var(--accent-hover); }

.fs-chips { display: flex; flex-wrap: wrap; gap: 7px; }
.chip {
  height: 32px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface-0);
  color: var(--text-2);
  font-size: 12.5px;
  cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.chip:hover { color: var(--text); border-color: var(--line-strong); }
.chip.on {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
  font-weight: 600;
}
.fs-inline-add { display: flex; gap: 8px; }
.fs-inline-add .input { flex: 1; min-width: 0; min-height: 36px; }
.fs-textarea { resize: vertical; font: inherit; min-height: 82px; }

.fs-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 11px 13px;
  border-radius: var(--r-sm);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
}
.fs-sw-title { font-size: 13.5px; font-weight: 600; color: var(--text); }
.fs-sw-sub { font-size: 12px; color: var(--text-3); margin-top: 2px; }
.toggle-pill {
  flex: none;
  width: 46px;
  height: 26px;
  padding: 3px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface-3);
  cursor: pointer;
  display: flex;
  align-items: center;
  transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease);
}
.toggle-pill[aria-checked='true'] { background: var(--accent); border-color: var(--accent); }
.toggle-pill:disabled { opacity: 0.5; cursor: not-allowed; }
.toggle-knob {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--text);
  transition: transform var(--t-fast) var(--ease);
}
.toggle-pill[aria-checked='true'] .toggle-knob { transform: translateX(20px); background: var(--accent-ink); }

.fs-err { margin: 0; font-size: 13px; color: var(--bad-text); }
.fs-ops { display: flex; align-items: center; gap: 8px; }
.grow { flex: 1; }
.danger { color: var(--bad-text); }

@media (max-width: 640px) {
  .fs-backdrop { display: flex; align-items: flex-end; padding: 0; }
  .fs-sheet {
    width: 100%;
    border-radius: 20px 20px 0 0;
    border-left: 0;
    border-right: 0;
    border-bottom: 0;
    padding: 10px 16px calc(18px + env(safe-area-inset-bottom, 0px));
  }
  .grabber { display: block; }
  .fs-ops .btn { min-height: 42px; }
}
</style>
