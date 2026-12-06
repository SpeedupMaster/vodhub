<script setup lang="ts">
import BaseSheet from '../BaseSheet.vue';

withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    subtitle?: string;
    width?: number;
  }>(),
  { width: 560, subtitle: '' },
);

const emit = defineEmits<{ close: [] }>();
</script>

<template>
  <BaseSheet :open="open" :title="title" :subtitle="subtitle" :width="width" @close="emit('close')">
    <template v-if="$slots.badge" #badge><slot name="badge" /></template>
    <slot />
    <template v-if="$slots.banner" #banner><slot name="banner" /></template>
    <template v-if="$slots.footer" #footer><slot name="footer" /></template>
  </BaseSheet>
</template>
