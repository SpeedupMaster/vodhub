<script setup lang="ts">
import type { InviteCheck } from '@vodhub/shared';
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api, ApiError } from '../api.ts';

const route = useRoute();
const form = reactive({
  code: typeof route.query.code === 'string' ? route.query.code : '',
  username: '',
  displayName: '',
  password: '',
  password2: '',
});
const invite = ref<InviteCheck | null>(null);
const checking = ref(false);
const error = ref('');
const busy = ref(false);

const USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{1,31}$/;
const usernameOk = computed(() => !form.username || USERNAME_RE.test(form.username.trim().toLowerCase()));
const mismatch = computed(() => !!form.password2 && form.password !== form.password2);
const canSubmit = computed(
  () => !!invite.value?.valid && USERNAME_RE.test(form.username.trim().toLowerCase()) && form.password.length >= 8 && form.password === form.password2,
);

async function check() {
  const code = form.code.trim();
  if (!code) return;
  checking.value = true;
  error.value = '';
  try {
    invite.value = await api.inviteCheck(code);
  } catch (e) {
    invite.value = null;
    error.value = e instanceof ApiError ? e.message : '网络错误';
  } finally {
    checking.value = false;
  }
}
onMounted(() => {
  if (form.code) void check();
});

async function submit() {
  if (!canSubmit.value) return;
  busy.value = true;
  error.value = '';
  try {
    await api.register({
      code: form.code.trim(),
      username: form.username.trim().toLowerCase(),
      password: form.password,
      displayName: form.displayName.trim() || undefined,
    });
    localStorage.setItem('vodhub:lastUser', form.username.trim().toLowerCase());
    location.assign('/');
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : '注册失败，请检查网络';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="login">
    <form class="panel card" @submit.prevent="invite?.valid ? submit() : check()">
      <div class="brand">
        <span class="mark" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z" /></svg></span>
        <span class="brand-name title-serif">VodHub</span>
      </div>
      <div class="intro">
        <h1 class="title-serif">受邀注册</h1>
        <p class="muted small">输入站长分享的邀请码创建你的观影账号。</p>
      </div>

      <label class="field">
        邀请码
        <span class="row">
          <input
            v-model="form.code"
            class="input mono"
            type="text"
            autocomplete="off"
            autocapitalize="characters"
            spellcheck="false"
            placeholder="ABCD-EFGH-JKLM"
            :readonly="invite?.valid"
            required
            @change="invite = null"
          />
          <button v-if="!invite?.valid" class="btn primary" type="button" :disabled="!form.code.trim() || checking" @click="check">
            {{ checking ? '检查中…' : '验证' }}
          </button>
        </span>
      </label>
      <p v-if="invite && !invite.valid" class="error-box" role="alert">{{ invite.reason }}</p>

      <template v-if="invite?.valid">
        <p class="ok small" role="status">邀请码有效{{ invite.role === 'admin' ? '（管理员账号）' : '' }}</p>
        <label class="field">
          用户名
          <input
            v-model="form.username"
            class="input"
            type="text"
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
            required
            :aria-invalid="!usernameOk"
            aria-describedby="u-hint"
          />
          <span id="u-hint" class="faint small" :class="{ bad: !usernameOk }">2–32 位小写字母、数字或 _ . -，登录时用</span>
        </label>
        <label class="field">
          显示名（可选）
          <input v-model="form.displayName" class="input" type="text" maxlength="20" autocomplete="nickname" />
        </label>
        <label class="field">
          密码
          <input v-model="form.password" class="input" type="password" autocomplete="new-password" minlength="8" required aria-describedby="p-hint" />
          <span id="p-hint" class="faint small">至少 8 位</span>
        </label>
        <label class="field">
          再输一次密码
          <input v-model="form.password2" class="input" type="password" autocomplete="new-password" required :aria-invalid="mismatch" />
          <span v-if="mismatch" class="bad small">两次输入的密码不一样</span>
        </label>
      </template>

      <p v-if="error" class="error-box" role="alert">{{ error }}</p>
      <button v-if="invite?.valid" class="btn primary submit" type="submit" :disabled="busy || !canSubmit">{{ busy ? '注册中…' : '注册并登录' }}</button>
      <div class="auth-foot">
        <span class="faint small">已经有账号？<RouterLink to="/login" class="link">返回登录</RouterLink></span>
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
.intro { display: grid; gap: 4px; }
h1 { margin: 0; font-size: 26px; line-height: 1.25; color: var(--text); }
p { margin: 0; }
.row { display: flex; gap: 8px; flex-wrap: nowrap; }
.row .input { flex: 1; min-width: 0; }
.small { font-size: 13px; }
.ok { color: var(--ok-text); }
.bad { color: var(--bad-text); }
.submit { min-height: 44px; border-radius: var(--radius); font-size: 15px; }
.auth-foot { padding-top: 14px; border-top: 1px solid var(--line-soft); }
</style>
