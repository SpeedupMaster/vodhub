<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{ page: number; total: number; pageSize: number }>();
const emit = defineEmits<{ go: [page: number] }>();
const pages = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)));
</script>

<template>
  <nav v-if="pages > 1" class="pager" aria-label="分页">
    <button class="btn small" type="button" :disabled="page <= 1" @click="emit('go', page - 1)">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
      上一页
    </button>
    <span class="mono page-num"><b>{{ page }}</b> <span class="faint">/ {{ pages }}</span></span>
    <button class="btn small" type="button" :disabled="page >= pages" @click="emit('go', page + 1)">
      下一页
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
    </button>
  </nav>
</template>

<style scoped>
.pager { display: flex; justify-content: center; align-items: center; gap: 14px; margin-top: 36px; }
.page-num {
  min-width: 72px;
  text-align: center;
  font-size: 13px;
  color: var(--text-2);
}
.page-num b { color: var(--text); font-weight: 600; }
</style>
