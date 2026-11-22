<script setup lang="ts">
import { ref } from 'vue';
import { useRoute } from 'vue-router';
import { api, ApiError } from '../api.ts';

const route = useRoute();
const password = ref('');
const error = ref('');
const busy = ref(false);

async function submit() {
  if (!password.value) return;
  busy.value = true;
  error.value = '';
  try {
    await api.login(password.value);
    const next = typeof route.query.next === 'string' && route.query.next.startsWith('/') && !route.query.next.startsWith('//') ? route.query.next : '/';
    location.assign(next); // 整页跳转，重新走一次登录检查
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : '登录失败，请检查网络';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="login">
    <form class="panel card" @submit.prevent="submit">
      <h1 class="title-serif">VodHub</h1>
      <p class="muted">私人影视站，请输入访问密码。</p>
      <label class="field">
        访问密码
        <input v-model="password" class="input" type="password" autocomplete="current-password" autofocus required />
      </label>
      <p v-if="error" class="error-box" role="alert">{{ error }}</p>
      <button class="btn primary" type="submit" :disabled="busy || !password">{{ busy ? '登录中…' : '进入' }}</button>
    </form>
  </div>
</template>

<style scoped>
.login { min-height: 100vh; display: grid; place-items: center; padding: 24px; }
.panel { width: min(380px, 100%); padding: 32px; display: grid; gap: 16px; }
h1 { margin: 0; font-size: 32px; color: var(--accent); }
p { margin: 0; }
</style>
