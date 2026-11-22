<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import AppHeader from './components/AppHeader.vue';

const route = useRoute();
// 首次导航完成前 route 还是初始位置（没有 meta）：先不渲染顶栏，免得登录页上也去请求未读数
const bare = computed(() => route.matched.length === 0 || Boolean(route.meta.bare));
</script>

<template>
  <AppHeader v-if="!bare" />
  <main>
    <RouterView />
  </main>
</template>
