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
      <h1 class="title-serif">VodHub</h1>
      <p class="muted">用站长给你的邀请码注册账号。</p>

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
          <button v-if="!invite?.valid" class="btn" type="button" :disabled="!form.code.trim() || checking" @click="check">
            {{ checking ? '检查中…' : '下一步' }}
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
      <button v-if="invite?.valid" class="btn primary" type="submit" :disabled="busy || !canSubmit">{{ busy ? '注册中…' : '注册并登录' }}</button>
      <p class="faint small">已经有账号？<RouterLink to="/login" class="link">登录</RouterLink></p>
    </form>
  </div>
</template>

<style scoped>
.login { min-height: 100vh; display: grid; place-items: center; padding: 24px; }
.panel { width: min(400px, 100%); padding: 32px; display: grid; gap: 16px; }
h1 { margin: 0; font-size: 32px; color: var(--accent); }
p { margin: 0; }
.row { display: flex; gap: 8px; }
.row .input { flex: 1; min-width: 0; }
.small { font-size: 13px; }
.ok { color: var(--ok); }
.bad { color: var(--bad); }
.link { color: var(--accent); text-decoration: underline; }
</style>
