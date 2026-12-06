<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import type { TwoFactorLoginResult } from '@vodhub/shared';
import { api, ApiError } from '../api.ts';
import TwoFactorStep from '../components/TwoFactorStep.vue';
import { loadMe } from '../lib/session.ts';

const LAST_USER = 'vodhub:lastUser';

const route = useRoute();
const username = ref(localStorage.getItem(LAST_USER) ?? '');
const password = ref('');
const error = ref('');
const busy = ref(false);
const recovery = ref(false);
const registrationOpen = ref(false);
/** 密码对了，等两步验证码 */
const needCode = ref(false);

onMounted(async () => {
  const info = await loadMe(true).catch(() => null);
  recovery.value = info?.recovery ?? false;
  registrationOpen.value = info?.registrationOpen ?? false;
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
    const r = await api.login(username.value.trim(), password.value);
    if (username.value.trim()) localStorage.setItem(LAST_USER, username.value.trim().toLowerCase());
    else localStorage.removeItem(LAST_USER);
    if (r.twoFactor) {
      needCode.value = true;
      password.value = '';
      return;
    }
    location.assign(safeNext(route.query.next));
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : '登录失败，请检查网络';
  } finally {
    busy.value = false;
  }
}

function afterCode(r: TwoFactorLoginResult) {
  if (r.usedRecovery) sessionStorage.setItem('vodhub:recoveryLeft', String(r.recoveryLeft));
  location.assign(r.usedRecovery ? '/account#two-factor' : safeNext(route.query.next));
}
</script>

<template>
  <div class="login">
    <div v-if="needCode" class="panel card">
      <div class="brand">
        <span class="mark" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z" /></svg></span>
        <span class="brand-name title-serif">VodHub</span>
      </div>
      <h1 class="title-serif">两步验证</h1>
      <TwoFactorStep @done="afterCode" @cancel="needCode = false" />
    </div>
    <form v-else class="panel card" @submit.prevent="submit">
      <div class="brand">
        <span class="mark" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z" /></svg></span>
        <span class="brand-name title-serif">VodHub</span>
      </div>
      <div class="intro">
        <h1 class="title-serif">登录放映室</h1>
        <p class="muted small">私人影视站，输入账号与密码进入。</p>
      </div>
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
      <button class="btn primary submit" type="submit" :disabled="busy || !password">{{ busy ? '登录中…' : '登录' }}</button>
      <div v-if="recovery || registrationOpen" class="auth-foot">
        <RouterLink v-if="recovery" to="/forgot" class="link small">忘记密码？</RouterLink>
        <span v-if="registrationOpen" class="faint small">还没有账号？<RouterLink to="/register" class="link">注册账号</RouterLink></span>
      </div>
    </form>
  </div>
</template>

<style scoped>
.login {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 28px 20px;
  background: radial-gradient(ellipse 64% 48% at 50% 0%, rgb(242 166 59 / 0.11), transparent 72%), var(--bg);
}
.panel {
  width: min(410px, 100%);
  padding: 34px 32px 28px;
  border-radius: var(--r-xl);
  box-shadow: var(--shadow-lg), var(--rim);
  display: grid;
  gap: 18px;
}
.brand { display: inline-flex; align-items: center; gap: 10px; }
.mark {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--accent);
  color: var(--accent-ink);
  display: grid;
  place-items: center;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.25), 0 4px 12px rgb(242 166 59 / 0.28);
}
.brand-name { font-size: 19px; color: var(--text); }
.intro { display: grid; gap: 4px; }
h1 { margin: 0; font-size: 26px; line-height: 1.25; color: var(--text); }
p { margin: 0; }
.small { font-size: 13px; }
.submit { min-height: 44px; border-radius: var(--radius); font-size: 15px; margin-top: 2px; }
.auth-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 14px;
  border-top: 1px solid var(--line-soft);
}
</style>
