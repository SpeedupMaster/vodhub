<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, ApiError } from '../api.ts';
import TwoFactorStep from '../components/TwoFactorStep.vue';
import { loadMe } from '../lib/session.ts';

const LAST_USER = 'vodhub:lastUser';

const step = ref<'ask' | 'reset' | 'code'>('ask');
const login = ref(localStorage.getItem(LAST_USER) ?? '');
const code = ref('');
const password = ref('');
const password2 = ref('');
const error = ref('');
const info = ref('');
const busy = ref(false);
/** null：还在检查；false：站点没配置邮件服务 */
const available = ref<boolean | null>(null);

onMounted(async () => {
  try {
    available.value = (await loadMe(true)).recovery;
  } catch {
    available.value = true; // 网络问题时让用户试，接口会给出原因
  }
});

async function send() {
  if (!login.value.trim()) return;
  busy.value = true;
  error.value = '';
  try {
    await api.forgot(login.value.trim());
    step.value = 'reset';
    info.value = '如果这个账号在“推送设置”里验证过邮箱，验证码已经发过去了（15 分钟内有效）。没收到可以看看垃圾邮件，或 1 分钟后重发。';
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : '发送失败，请检查网络';
  } finally {
    busy.value = false;
  }
}

async function reset() {
  if (password.value !== password2.value) {
    error.value = '两次输入的新密码不一样';
    return;
  }
  busy.value = true;
  error.value = '';
  try {
    const r = await api.resetPassword(login.value.trim(), code.value.trim(), password.value);
    if (!login.value.includes('@')) localStorage.setItem(LAST_USER, login.value.trim().toLowerCase());
    // 开了两步验证：密码已经改好，还要输入验证器的数字才能登录
    if (r.twoFactor) step.value = 'code';
    else location.assign('/'); // 已经登录了；其他设备都已退出
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : '重置失败，请检查网络';
  } finally {
    busy.value = false;
  }
}

function goHome() {
  location.assign('/');
}
function goLogin() {
  location.assign('/login');
}
</script>

<template>
  <div class="login">
    <div class="panel card">
      <div class="brand">
        <span class="mark" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z" /></svg></span>
        <span class="brand-name title-serif">VodHub</span>
      </div>
      <h1 class="title-serif">找回密码</h1>

      <template v-if="available === false">
        <p class="muted">这个站点没有配置邮件服务，不能自助找回密码。请联系管理员在后台“用户”里重置。</p>
        <p class="faint small tip-box">站长忘记密码：在服务器的 <span class="mono">.env</span> 里加 <span class="mono">RESET_OWNER_PASSWORD=true</span> 并重启。</p>
      </template>

      <form v-else-if="step === 'ask'" class="form" @submit.prevent="send">
        <p class="muted small">验证码会发到你在“推送设置”里验证过的邮箱。</p>
        <label class="field">
          用户名或邮箱
          <input v-model="login" class="input" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus />
        </label>
        <p v-if="error" class="error-box" role="alert">{{ error }}</p>
        <button class="btn primary submit" type="submit" :disabled="busy || !login.trim() || available === null">{{ busy ? '发送中…' : '发送验证码' }}</button>
      </form>

      <template v-else-if="step === 'code'">
        <p class="muted small" role="status">新密码已设置。这个账号开启了两步验证，还要输入验证码才能登录。</p>
        <TwoFactorStep @done="goHome" @cancel="goLogin" />
      </template>

      <form v-else class="form" @submit.prevent="reset">
        <p class="muted small" role="status">{{ info }}</p>
        <input type="text" class="sr-only" :value="login" autocomplete="username" tabindex="-1" aria-hidden="true" readonly />
        <label class="field">
          验证码
          <input v-model="code" class="input code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required autofocus />
        </label>
        <label class="field">
          新密码
          <input v-model="password" class="input" type="password" autocomplete="new-password" minlength="8" required />
          <span class="faint small">至少 8 位</span>
        </label>
        <label class="field">
          再输一次新密码
          <input v-model="password2" class="input" type="password" autocomplete="new-password" required />
        </label>
        <p v-if="error" class="error-box" role="alert">{{ error }}</p>
        <button class="btn primary submit" type="submit" :disabled="busy || code.trim().length !== 6 || password.length < 8 || !password2">
          {{ busy ? '提交中…' : '设置新密码并登录' }}
        </button>
        <button class="btn ghost small" type="button" :disabled="busy" @click="(step = 'ask'), (error = '')">重新发送验证码</button>
      </form>

      <div class="auth-foot">
        <RouterLink to="/login" class="link small">← 返回登录</RouterLink>
      </div>
    </div>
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
  width: min(420px, 100%);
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
.form { display: grid; gap: 16px; }
h1 { margin: 0; font-size: 26px; line-height: 1.25; color: var(--text); }
p { margin: 0; }
.small { font-size: 13px; }
.tip-box { padding: 11px 13px; border-radius: var(--radius); background: var(--surface-0); border: 1px solid var(--line-soft); line-height: 1.6; }
.code { font-family: var(--mono); letter-spacing: 0.3em; font-size: 18px; text-align: center; }
.submit { min-height: 44px; border-radius: var(--radius); font-size: 15px; }
.auth-foot { padding-top: 14px; border-top: 1px solid var(--line-soft); }
</style>
