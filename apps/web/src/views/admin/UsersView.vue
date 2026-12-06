<script setup lang="ts">
import type { UserAdminItem, UserRole, UsersOverview } from '@vodhub/shared';
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '../../api.ts';
import AdminSheet from '../../components/admin/AdminSheet.vue';
import { useToast } from '../../composables/useToast.ts';
import { formatWatchHours, usernameMatchesDeleteConfirm } from '../../lib/adminHelpers.ts';
import { user as me } from '../../lib/session.ts';
import { ago } from '../../lib/time.ts';

const data = ref<UsersOverview | null>(null);
const error = ref('');
const { message: toast, show: flash } = useToast(4000);
const busy = ref<string | null>(null);
const copyFallback = ref<string | null>(null);

async function refresh() {
  try {
    data.value = await api.admin.users();
    error.value = '';
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(refresh);

async function act(key: string, fn: () => Promise<string | void>) {
  busy.value = key;
  try {
    const msg = await fn();
    if (msg) flash(msg);
    await refresh();
  } catch (e) {
    flash((e as Error).message);
  } finally {
    busy.value = null;
  }
}

const isOwner = computed(() => !!me.value?.owner);
const editable = (u: UserAdminItem) => !u.owner && u.key !== me.value?.key && (u.role !== 'admin' || isOwner.value);
const roleText = (u: UserAdminItem) => (u.owner ? '站长' : u.role === 'admin' ? '管理员' : '成员');

const summary = computed(() => {
  const list = data.value?.users ?? [];
  const admins = list.filter((u) => u.owner || u.role === 'admin').length;
  const twoFactor = list.filter((u) => u.twoFactor).length;
  return { total: list.length, admins, twoFactor };
});

// ---------- 站点用户注册开关 ----------
const registerUrl = computed(() => (typeof location !== 'undefined' ? `${location.origin}/register` : '/register'));

const toggleRegistration = () =>
  act('reg-switch', async () => {
    if (!data.value) return;
    const next = !data.value.registrationOpen;
    await api.admin.setRegistration(next);
    return next ? '已开放新用户注册，可将注册链接发给家人朋友' : '已关闭新用户注册';
  });

async function copyText(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    copyFallback.value = null;
    flash(`${what}已复制`);
  } catch {
    copyFallback.value = text;
  }
}

// ---------- 行内二次确认（停用 / 重置密码 / 关闭 2FA） ----------
type InlineAction = { key: string; kind: 'disable' | 'resetPw' | 'reset2fa' };
const pendingInline = ref<InlineAction | null>(null);
const isPending = (key: string, kind: InlineAction['kind']) =>
  pendingInline.value?.key === key && pendingInline.value?.kind === kind;

const setRole = (u: UserAdminItem, role: UserRole) =>
  act(`u:${u.key}`, async () => {
    await api.admin.updateUser(u.key, { role });
    return role === 'admin' ? `${u.displayName} 已设为管理员` : `${u.displayName} 已改为普通成员`;
  });

const setDisabled = (u: UserAdminItem, disabled: boolean) =>
  act(`u:${u.key}`, async () => {
    pendingInline.value = null;
    await api.admin.updateUser(u.key, { disabled });
    return disabled ? `已停用 ${u.displayName}` : `已重新启用 ${u.displayName}`;
  });

const tempPw = ref<{ name: string; username: string; password: string; created?: boolean } | null>(null);
const tempPwCopyNote = ref('');
const resetPassword = (u: UserAdminItem) =>
  act(`u:${u.key}`, async () => {
    pendingInline.value = null;
    const r = await api.admin.resetUserPassword(u.key);
    tempPwCopyNote.value = '';
    tempPw.value = { name: u.displayName, username: u.username, password: r.password };
  });

// ---------- 手动添加成员 ----------
const USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{1,31}$/;
const createOpen = ref(false);
const createBusy = ref(false);
const createError = ref('');
const createForm = reactive<{ username: string; displayName: string; password: string; role: UserRole }>({
  username: '',
  displayName: '',
  password: '',
  role: 'user',
});
const createUsernameOk = computed(
  () => !createForm.username || USERNAME_RE.test(createForm.username.trim().toLowerCase()),
);
const createPasswordOk = computed(() => !createForm.password || createForm.password.length >= 8);
const canCreate = computed(
  () => USERNAME_RE.test(createForm.username.trim().toLowerCase()) && createPasswordOk.value && !createBusy.value,
);

function openCreate() {
  pendingInline.value = null;
  createError.value = '';
  Object.assign(createForm, { username: '', displayName: '', password: '', role: 'user' as UserRole });
  createOpen.value = true;
}

async function submitCreate() {
  if (!canCreate.value) return;
  createBusy.value = true;
  createError.value = '';
  try {
    const res = await api.admin.createUser({
      username: createForm.username.trim().toLowerCase(),
      displayName: createForm.displayName.trim() || undefined,
      password: createForm.password || undefined,
      role: isOwner.value ? createForm.role : 'user',
    });
    data.value = res.overview;
    createOpen.value = false;
    if (res.generatedPassword) {
      tempPwCopyNote.value = '';
      tempPw.value = {
        name: res.user.displayName,
        username: res.user.username,
        password: res.generatedPassword,
        created: true,
      };
    } else {
      flash(`已添加成员「${res.user.displayName}」`);
    }
  } catch (e) {
    createError.value = (e as Error).message;
  } finally {
    createBusy.value = false;
  }
}

async function copyTempPassword(pw: string) {
  try {
    await navigator.clipboard.writeText(pw);
    tempPwCopyNote.value = '临时密码已复制到剪贴板';
  } catch {
    tempPwCopyNote.value = '当前环境不支持自动复制，请直接点选上方密码框手动复制';
  }
}

const resetTwoFactor = (u: UserAdminItem) =>
  act(`u:${u.key}`, async () => {
    pendingInline.value = null;
    await api.admin.resetUserTwoFactor(u.key);
    return `已关闭 ${u.displayName} 的两步验证`;
  });

// ---------- 暖黑弹窗确认删除账号（零原生 prompt） ----------
const deleteTarget = ref<UserAdminItem | null>(null);
const deleteInput = ref('');
const deleteMatch = computed(() =>
  deleteTarget.value ? usernameMatchesDeleteConfirm(deleteInput.value, deleteTarget.value.username) : false,
);

function openDelete(u: UserAdminItem) {
  pendingInline.value = null;
  deleteTarget.value = u;
  deleteInput.value = '';
}

const confirmDelete = () =>
  act(`u:${deleteTarget.value?.key ?? ''}`, async () => {
    const u = deleteTarget.value;
    if (!u || !deleteMatch.value) return;
    await api.admin.deleteUser(u.key);
    deleteTarget.value = null;
    deleteInput.value = '';
    return `已永久删除账号 ${u.displayName}`;
  });

function loginLine(u: UserAdminItem) {
  const parts: string[] = [];
  if (u.lastLoginAt) parts.push(`${ago(u.lastLoginAt)}登录`);
  else if (!u.owner) parts.push('尚未登录');
  if (u.owner && !u.hasPassword) parts.push(data.value?.sitePassword ? '使用 SITE_PASSWORD 登录' : '尚未设置密码');
  return parts.join(' · ');
}
</script>

<template>
  <div class="a-stack">
    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="toast" class="a-toast" role="status">{{ toast }}</p>
    <p v-if="!data && !error" class="empty">加载中…</p>

    <template v-if="data">
      <!-- 顶部：站点用户注册开关控制带（取代原邀请码体系） -->
      <section v-if="!data.authRequired" class="status-ribbon reg-ribbon warn-ribbon" aria-label="免密码模式提示">
        <div class="reg-info">
          <div class="reg-head">
            <span class="dot warn" aria-hidden="true"></span>
            <strong>当前为免密码模式</strong>
          </div>
          <p class="faint reg-desc">
            未设置 SITE_PASSWORD 且站长未设密码，所有访问者均为站长。给站长设置密码后即可在此开启新用户注册。
          </p>
        </div>
        <div class="ribbon-actions">
          <RouterLink to="/account" class="btn small primary">去设置站长密码 →</RouterLink>
        </div>
      </section>

      <section v-else class="status-ribbon reg-ribbon" :class="{ open: data.registrationOpen }" aria-label="站点用户注册开关">
        <div class="reg-info">
          <div class="reg-head">
            <span class="dot" :class="data.registrationOpen ? 'ok' : 'off'" aria-hidden="true"></span>
            <strong>站点用户注册：{{ data.registrationOpen ? '已开放' : '已关闭' }}</strong>
            <span class="badge" :class="data.registrationOpen ? 'ok' : 'line'">
              {{ data.registrationOpen ? '允许访客自主注册' : '仅已有账号可登录' }}
            </span>
          </div>
          <p class="faint reg-desc">
            {{
              data.registrationOpen
                ? '登录页已展示注册入口，新注册账号默认为普通成员；不需要时建议随时关闭。'
                : '关闭期间不对外开放注册入口，已有成员的正常登录与观影不受影响。'
            }}
          </p>
        </div>
        <div class="ribbon-actions">
          <button
            v-if="data.registrationOpen"
            type="button"
            class="btn small ghost"
            @click="copyText(registerUrl, '注册页链接')"
          >
            复制注册链接
          </button>
          <button
            type="button"
            class="btn small"
            :class="data.registrationOpen ? 'ghost' : 'primary'"
            :disabled="busy === 'reg-switch'"
            @click="toggleRegistration"
          >
            {{ busy === 'reg-switch' ? '更新中…' : data.registrationOpen ? '关闭注册' : '开放注册' }}
          </button>
        </div>
      </section>

      <!-- 复制降级框（无原生 prompt） -->
      <div v-if="copyFallback" class="inline-confirm warn">
        <span class="ic-text">浏览器限制了剪贴板，请手动复制：<code class="mono" style="user-select: all">{{ copyFallback }}</code></span>
        <div class="ic-acts">
          <button type="button" class="btn small ghost" @click="copyFallback = null">关闭</button>
        </div>
      </div>

      <!-- 单栏成员列表 -->
      <section class="cinema-card" aria-labelledby="users-h">
        <div class="card-h">
          <h2 id="users-h">站点成员 <span class="cnt-pill">{{ summary.total }}</span></h2>
          <div class="end">
            <span class="hint">
              {{ summary.admins }} 位管理员 · {{ summary.twoFactor }}/{{ summary.total }} 开启两步验证
            </span>
            <button v-if="data.authRequired" type="button" class="btn small primary" @click="openCreate">
              + 添加成员
            </button>
          </div>
        </div>

        <ul class="c-list">
          <li v-for="u in data.users" :key="u.key" class="u-item" :class="{ off: u.disabled }">
            <div class="u-main">
              <span class="avatar" aria-hidden="true">{{ u.displayName.slice(0, 1).toUpperCase() }}</span>
              <div class="u-body">
                <div class="u-line">
                  <strong>{{ u.displayName }}</strong>
                  <span class="faint mono small">@{{ u.username }}</span>
                  <span class="badge" :class="u.owner || u.role === 'admin' ? 'accent' : 'line'">{{ roleText(u) }}</span>
                  <span v-if="u.disabled" class="badge bad">已停用</span>
                  <span v-if="u.twoFactor" class="badge ok">两步验证</span>
                  <span v-if="u.key === me?.key" class="faint small">（你）</span>
                </div>
                <div class="u-stats small">
                  <span>30 天观看 <b>{{ formatWatchHours(u.watch30) }}</b></span>
                  <span>追剧 <b class="mono">{{ u.follows }}</b></span>
                  <span>登录设备 <b class="mono">{{ u.sessions }}</b></span>
                  <span v-if="loginLine(u)" :class="u.owner && !u.hasPassword && !data.sitePassword ? 'warn-t' : ''">{{ loginLine(u) }}</span>
                </div>
              </div>

              <div v-if="editable(u)" class="c-acts u-ops">
                <template v-if="isOwner">
                  <button v-if="u.role === 'user'" type="button" class="btn small ghost" :disabled="busy === `u:${u.key}`" @click="setRole(u, 'admin')">设为管理员</button>
                  <button v-else type="button" class="btn small ghost" :disabled="busy === `u:${u.key}`" @click="setRole(u, 'user')">取消管理员</button>
                </template>
                <button
                  type="button"
                  class="btn small ghost"
                  :disabled="busy === `u:${u.key}`"
                  @click="pendingInline = isPending(u.key, 'resetPw') ? null : { key: u.key, kind: 'resetPw' }"
                >
                  重置密码
                </button>
                <button
                  v-if="u.twoFactor"
                  type="button"
                  class="btn small ghost"
                  :disabled="busy === `u:${u.key}`"
                  @click="pendingInline = isPending(u.key, 'reset2fa') ? null : { key: u.key, kind: 'reset2fa' }"
                >
                  关闭 2FA
                </button>
                <button
                  v-if="u.disabled"
                  type="button"
                  class="btn small ghost"
                  :disabled="busy === `u:${u.key}`"
                  @click="setDisabled(u, false)"
                >
                  启用
                </button>
                <button
                  v-else
                  type="button"
                  class="btn small ghost"
                  :disabled="busy === `u:${u.key}`"
                  @click="pendingInline = isPending(u.key, 'disable') ? null : { key: u.key, kind: 'disable' }"
                >
                  停用
                </button>
                <button type="button" class="btn small ghost danger" :disabled="busy === `u:${u.key}`" @click="openDelete(u)">删除</button>
              </div>
              <RouterLink v-else-if="u.key === me?.key" to="/account" class="btn small ghost">我的账号</RouterLink>
            </div>

            <!-- 内联二次确认条（彻底替代原生 confirm） -->
            <div v-if="isPending(u.key, 'disable')" class="inline-confirm warn" role="alert">
              <span class="ic-text">确定停用「{{ u.displayName }}」？TA 的所有设备会立即退出登录，历史数据保留且随时可恢复启用。</span>
              <div class="ic-acts">
                <button type="button" class="btn small ghost" @click="pendingInline = null">取消</button>
                <button type="button" class="btn small danger" :disabled="busy === `u:${u.key}`" @click="setDisabled(u, true)">确认停用</button>
              </div>
            </div>
            <div v-else-if="isPending(u.key, 'resetPw')" class="inline-confirm warn" role="alert">
              <span class="ic-text">确定重置「{{ u.displayName }}」的密码？将生成一次性临时密码，且 TA 的所有设备会退出登录。</span>
              <div class="ic-acts">
                <button type="button" class="btn small ghost" @click="pendingInline = null">取消</button>
                <button type="button" class="btn small primary" :disabled="busy === `u:${u.key}`" @click="resetPassword(u)">确认重置</button>
              </div>
            </div>
            <div v-else-if="isPending(u.key, 'reset2fa')" class="inline-confirm" role="alert">
              <span class="ic-text">确定关闭「{{ u.displayName }}」的两步验证？仅在 TA 遗失设备且丢失恢复码时使用，所有设备会退出登录。</span>
              <div class="ic-acts">
                <button type="button" class="btn small ghost" @click="pendingInline = null">取消</button>
                <button type="button" class="btn small danger" :disabled="busy === `u:${u.key}`" @click="resetTwoFactor(u)">确认关闭 2FA</button>
              </div>
            </div>
          </li>
        </ul>
      </section>
    </template>

    <!-- 手动添加成员弹窗 -->
    <AdminSheet
      :open="createOpen"
      title="添加成员"
      subtitle="手动创建成员账号；密码留空时会自动生成一次性随机密码"
      :width="460"
      @close="createOpen = false"
    >
      <form id="create-user-form" class="del-form" @submit.prevent="submitCreate">
        <label class="field">
          用户名
          <input
            v-model="createForm.username"
            class="input mono"
            type="text"
            autocomplete="off"
            autocapitalize="none"
            spellcheck="false"
            placeholder="例如 alice"
            required
            :aria-invalid="!createUsernameOk"
          />
          <span class="small" :class="createUsernameOk ? 'faint' : 'bad-t'">
            2–32 位小写字母、数字或 _ . -，以字母或数字开头
          </span>
        </label>
        <label class="field">
          显示名（可选）
          <input v-model="createForm.displayName" class="input" type="text" maxlength="20" placeholder="留空默认使用用户名" />
        </label>
        <label v-if="isOwner" class="field">
          角色
          <select v-model="createForm.role" class="input">
            <option value="user">普通成员</option>
            <option value="admin">管理员</option>
          </select>
        </label>
        <label class="field">
          初始密码（可选）
          <input
            v-model="createForm.password"
            class="input"
            type="password"
            autocomplete="new-password"
            placeholder="留空则自动生成随机密码"
            :aria-invalid="!createPasswordOk"
          />
          <span class="small" :class="createPasswordOk ? 'faint' : 'bad-t'">
            {{ createPasswordOk ? '手填时至少 8 位；留空将在创建后显示一次随机密码' : '密码至少 8 位' }}
          </span>
        </label>
        <p v-if="createError" class="error-box" role="alert">{{ createError }}</p>
      </form>
      <template #footer>
        <span></span>
        <div class="row">
          <button type="button" class="btn small ghost" @click="createOpen = false">取消</button>
          <button type="submit" form="create-user-form" class="btn small primary" :disabled="!canCreate">
            {{ createBusy ? '创建中…' : '创建账号' }}
          </button>
        </div>
      </template>
    </AdminSheet>

    <!-- 临时密码弹窗 -->
    <AdminSheet
      :open="!!tempPw"
      :title="tempPw ? (tempPw.created ? `已创建「${tempPw.name}」并生成初始密码` : `${tempPw.name} 的新临时密码`) : ''"
      subtitle="此密码只显示这一次，请尽快发给对方并在账号页修改"
      :width="440"
      @close="tempPw = null"
    >
      <template v-if="tempPw">
        <p class="small" style="margin: 0">用户名：<span class="mono">{{ tempPw.username }}</span></p>
        <div class="code-box mono">{{ tempPw.password }}</div>
        <p v-if="tempPwCopyNote" class="small faint" role="status" style="margin: 0">{{ tempPwCopyNote }}</p>
      </template>
      <template v-if="tempPw" #footer>
        <button type="button" class="btn small" @click="copyTempPassword(tempPw.password)">复制密码</button>
        <button type="button" class="btn small primary" @click="tempPw = null">完成</button>
      </template>
    </AdminSheet>

    <!-- 永久删除用户确认弹窗（替代原生 prompt） -->
    <AdminSheet
      :open="!!deleteTarget"
      :title="deleteTarget ? `删除账号「${deleteTarget.displayName}」` : ''"
      subtitle="此操作将永久删除该账号及其观影记录、追剧、收藏与推送设置，无法恢复"
      :width="440"
      @close="deleteTarget = null"
    >
      <form v-if="deleteTarget" id="del-user-form" class="del-form" @submit.prevent="confirmDelete">
        <label class="field">
          请输入用户名 <code class="mono" style="color: var(--bad-text)">{{ deleteTarget.username }}</code> 以确认删除
          <input v-model="deleteInput" class="input mono" autocomplete="off" spellcheck="false" :placeholder="deleteTarget.username" />
        </label>
      </form>
      <template v-if="deleteTarget" #footer>
        <span></span>
        <div class="row">
          <button type="button" class="btn small ghost" @click="deleteTarget = null">取消</button>
          <button type="submit" form="del-user-form" class="btn small danger" :disabled="!deleteMatch || busy === `u:${deleteTarget.key}`">
            永久删除
          </button>
        </div>
      </template>
    </AdminSheet>
  </div>
</template>

<style scoped>
.reg-ribbon.open {
  border-color: rgb(71 201 134 / 0.34);
  background: linear-gradient(90deg, rgb(71 201 134 / 0.075), transparent 46%), var(--surface);
}
.reg-ribbon.warn-ribbon {
  border-color: rgb(234 185 73 / 0.32);
  background: linear-gradient(90deg, rgb(234 185 73 / 0.07), transparent 46%), var(--surface);
}
.reg-info { flex: 1 1 360px; min-width: 0; display: grid; gap: 4px; }
.reg-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 15px; }
.reg-desc { margin: 0; font-size: 13px; }

.u-item {
  display: grid;
  gap: 10px;
  padding: 14px 0;
  border-top: 1px solid var(--row-line);
}
.u-item:first-child { border-top: 0; }
.u-item.off .u-body { opacity: 0.6; }
.u-main { display: flex; align-items: center; gap: 12px 14px; flex-wrap: wrap; }
.avatar {
  flex: none;
  width: 38px;
  height: 38px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  color: var(--accent-text);
  font-weight: 700;
}
.u-body { flex: 1 1 260px; min-width: 0; display: grid; gap: 4px; }
.u-line { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; }
.u-stats { display: flex; flex-wrap: wrap; gap: 4px 14px; color: var(--text-3); }
.u-stats b { color: var(--text-2); font-weight: 500; }
.small { font-size: 12.5px; }
.warn-t { color: var(--warn); }
.bad-t { color: var(--bad-text); }
.u-ops { margin-left: auto; }

.code-box {
  padding: 14px 16px;
  border-radius: var(--radius);
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  font-size: 20px;
  letter-spacing: 0.06em;
  color: var(--accent-text);
  user-select: all;
  word-break: break-all;
}
.del-form { display: grid; gap: 12px; }

@media (max-width: 640px) {
  .u-ops { width: 100%; margin-left: 0; }
}
</style>
