<script setup lang="ts">
import type { KeywordSub } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ago } from '../../lib/time.ts';

const props = defineProps<{
  open: boolean;
  keywords: KeywordSub[];
  error?: string;
}>();

const emit = defineEmits<{
  close: [];
  add: [keyword: string];
  remove: [id: number];
}>();

const inputVal = ref('');
const inputEl = ref<HTMLInputElement | null>(null);

const pending = computed(() => props.keywords.filter((k) => !k.matched));
const matched = computed(() => props.keywords.filter((k) => k.matched));

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      requestAnimationFrame(() => inputEl.value?.focus());
    }
  },
);

function submit() {
  const kw = inputVal.value.trim();
  if (!kw) return;
  emit('add', kw);
  inputVal.value = '';
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && props.open) emit('close');
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="rm-backdrop" @click.self="emit('close')">
      <section class="rm-card" role="dialog" aria-modal="true" aria-labelledby="rm-title">
        <div class="grabber" aria-hidden="true" />
        <div class="rm-head">
          <div>
            <h2 id="rm-title" class="title-serif">预约还没收录的剧</h2>
            <p class="rm-sub">任一采集源收录后第一时间通知你，并自动加入追剧清单。</p>
          </div>
          <button type="button" class="btn ghost small" aria-label="关闭预约弹窗" @click="emit('close')">✕</button>
        </div>

        <form class="rm-form" @submit.prevent="submit">
          <label class="sr-only" for="reserve-kw-input">预约片名</label>
          <input
            id="reserve-kw-input"
            ref="inputEl"
            v-model="inputVal"
            class="input rm-input"
            maxlength="40"
            placeholder="输入片名，例如：庆余年 第三季"
          />
          <button class="btn primary" type="submit" :disabled="!inputVal.trim()">预约</button>
        </form>

        <p v-if="error" class="rm-err">{{ error }}</p>

        <div v-if="pending.length || matched.length" class="rm-list-wrap">
          <ul class="rm-list">
            <li v-for="k in pending" :key="k.id" class="rm-row">
              <div class="rm-row-text">
                <b>“{{ k.keyword }}”</b>
                <span class="rm-row-sub">{{ ago(k.createdAt) }}预约</span>
              </div>
              <div class="rm-row-ops">
                <span class="status-pill wait">等待收录</span>
                <button type="button" class="btn ghost small" :aria-label="`取消预约 ${k.keyword}`" @click="emit('remove', k.id)">取消</button>
              </div>
            </li>
            <li v-for="k in matched" :key="k.id" class="rm-row">
              <div class="rm-row-text">
                <b>“{{ k.keyword }}”</b>
                <span class="rm-row-sub ok">
                  已上线 · <RouterLink :to="`/v/${k.matched!.id}`" @click="emit('close')">《{{ k.matched!.title }}》</RouterLink>
                </span>
              </div>
              <div class="rm-row-ops">
                <span class="status-pill ok">已自动追</span>
                <button type="button" class="btn ghost small" :aria-label="`删除预约记录 ${k.keyword}`" @click="emit('remove', k.id)">删除</button>
              </div>
            </li>
          </ul>
        </div>
        <p v-else class="rm-empty">还没有预约记录。输入想看但站内暂未收录的片名即可开始监控。</p>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.rm-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgb(var(--bg-rgb) / 0.72);
  backdrop-filter: blur(6px);
  display: grid;
  place-items: center;
  padding: 20px;
}
.rm-card {
  width: 100%;
  max-width: 480px;
  border-radius: var(--r-lg);
  background: var(--surface);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shadow-lg), var(--rim);
  padding: 20px 22px 22px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-height: 82vh;
  overflow-y: auto;
}
.grabber { display: none; width: 38px; height: 4px; border-radius: 99px; background: var(--line-strong); margin: 0 auto 2px; }
.rm-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.rm-head h2 { margin: 0; font-size: 19px; line-height: 1.3; }
.rm-sub { margin: 4px 0 0; font-size: 13px; color: var(--text-3); }
.rm-form { display: flex; gap: 8px; }
.rm-input { flex: 1; min-width: 0; }
.rm-err {
  margin: 0;
  padding: 9px 12px;
  border-radius: var(--r-sm);
  background: var(--bad-soft);
  border: 1px solid rgb(240 110 110 / 0.35);
  color: var(--bad-text);
  font-size: 13px;
}
.rm-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.rm-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--r-sm);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
}
.rm-row-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; font-size: 13.5px; }
.rm-row-sub { font-size: 12px; color: var(--text-3); }
.rm-row-sub.ok { color: var(--ok-text); }
.rm-row-sub.ok a { color: var(--ok-text); text-decoration: underline; }
.rm-row-ops { display: flex; align-items: center; gap: 6px; flex: none; }
.status-pill {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}
.status-pill.wait { background: var(--ad-soft); border: 1px solid rgb(130 159 255 / 0.32); color: var(--ad-text); }
.status-pill.ok { background: var(--ok-soft); border: 1px solid rgb(71 201 134 / 0.32); color: var(--ok-text); }
.rm-empty { margin: 0; font-size: 13px; color: var(--text-3); text-align: center; padding: 14px 8px; }

@media (max-width: 640px) {
  .rm-backdrop { display: flex; align-items: flex-end; padding: 0; }
  .rm-card {
    max-width: none;
    border-radius: 20px 20px 0 0;
    padding: 10px 16px calc(18px + env(safe-area-inset-bottom, 0px));
    max-height: 76vh;
  }
  .grabber { display: block; }
}
</style>
