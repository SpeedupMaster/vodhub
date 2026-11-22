<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api, ApiError } from '../api.ts';
import { loadMe } from '../lib/session.ts';

const LAST_USER = 'vodhub:lastUser';

const route = useRoute();
const username = ref(localStorage.getItem(LAST_USER) ?? '');
const password = ref('');
const error = ref('');
const busy = ref(false);
const recovery = ref(false);
onMounted(async () => {
  recovery.value = (await loadMe().catch(() => null))?.recovery ?? false;
});

/** 只接受站内路径，防止登录后跳到别的网站 */
function safeNext(v: unknown) {
  return typeof v === 'string' && v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/login') ? v : '/';
}

async function submit() {
  if (!password.value) return;
  busy.value = true;
  error.value = '';
  try {
    await api.login(username.value.trim(), password.value);
    if (username.value.trim()) localStorage.setItem(LAST_USER, username.value.trim().toLowerCase());
    else localStorage.removeItem(LAST_USER);
    location.assign(safeNext(route.query.next)); // 整页跳转，重新走一次登录检查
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
      <p class="muted">私人影视站，请登录。</p>
      <label class="field">
        用户名
        <input
          v-model="username"
          class="input"
          type="text"
          autocomplete="username"
          autocapitalize="none"
          spellcheck="false"
          placeholder="站长可以留空"
          :autofocus="!username"
        />
      </label>
      <label class="field">
        密码
        <input v-model="password" class="input" type="password" autocomplete="current-password" :autofocus="!!username" required />
      </label>
      <p v-if="error" class="error-box" role="alert">{{ error }}</p>
      <button class="btn primary" type="submit" :disabled="busy || !password">{{ busy ? '登录中…' : '登录' }}</button>
      <p v-if="recovery" class="faint small"><RouterLink to="/forgot" class="link">忘记密码？</RouterLink></p>
      <p class="faint small">收到了邀请码？<RouterLink to="/register" class="link">注册账号</RouterLink></p>
    </form>
  </div>
</template>

<style scoped>
.login { min-height: 100vh; display: grid; place-items: center; padding: 24px; }
.panel { width: min(380px, 100%); padding: 32px; display: grid; gap: 16px; }
h1 { margin: 0; font-size: 32px; color: var(--accent); }
p { margin: 0; }
.small { font-size: 13px; }
.link { color: var(--accent); text-decoration: underline; }
</style>
