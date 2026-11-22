<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import AppHeader from './components/AppHeader.vue';

const route = useRoute();
const bare = computed(() => Boolean(route.meta.bare));
</script>

<template>
  <AppHeader v-if="!bare" />
  <main>
    <RouterView />
  </main>
</template>
