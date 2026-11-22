<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{ page: number; total: number; pageSize: number }>();
const emit = defineEmits<{ go: [page: number] }>();
const pages = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)));
</script>

<template>
  <nav v-if="pages > 1" class="pager" aria-label="分页">
    <button class="btn small" type="button" :disabled="page <= 1" @click="emit('go', page - 1)">上一页</button>
    <span class="mono faint">{{ page }} / {{ pages }}</span>
    <button class="btn small" type="button" :disabled="page >= pages" @click="emit('go', page + 1)">下一页</button>
  </nav>
</template>

<style scoped>
.pager { display: flex; justify-content: center; align-items: center; gap: 16px; margin-top: 36px; }
</style>
