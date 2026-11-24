<script setup lang="ts">
import type { InviteItem, UserAdminItem, UserRole, UsersOverview } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { api } from '../../api.ts';
import { user as me } from '../../lib/session.ts';
import { ago } from '../../lib/time.ts';

const data = ref<UsersOverview | null>(null);
const error = ref('');
const toast = ref('');
const busy = ref<string | null>(null);
let toastTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => clearTimeout(toastTimer));

function flash(msg: string) {
  toast.value = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = ''), 4000);
}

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
/** 能不能在这里改这个账号（不能改站长、自己；只有站长能改管理员） */
const editable = (u: UserAdminItem) => !u.owner && u.key !== me.value?.key && (u.role !== 'admin' || isOwner.value);
const roleText = (u: UserAdminItem) => (u.owner ? '站长' : u.role === 'admin' ? '管理员' : '成员');

// ---------- 邀请码 ----------
const inviteForm = reactive({ role: 'user' as UserRole, maxUses: 1, expires: '7', note: '' });
const created = ref<string | null>(null);
const linkOf = (code: string) => `${location.origin}/register?code=${encodeURIComponent(code)}`;

const createInvite = () =>
  act('invite', async () => {
    const r = await api.admin.createInvite({
      role: inviteForm.role,
      maxUses: Number(inviteForm.maxUses),
      expiresDays: inviteForm.expires === 'never' ? null : Number(inviteForm.expires),
      note: inviteForm.note.trim(),
    });
    created.value = r.code;
    inviteForm.note = '';
  });

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    flash(`${what}已复制`);
  } catch {
    prompt(`复制${what}：`, text);
  }
}

const STATE_TEXT: Record<InviteItem['state'], string> = { active: '可用', used: '已用完', expired: '已过期', revoked: '已作废' };
const revoke = (i: InviteItem) =>
  act(`inv:${i.id}`, async () => {
    if (!confirm(`作废邀请码 ${i.code}？已经用它注册的账号不受影响。`)) return;
    await api.admin.revokeInvite(i.id);
    if (created.value === i.code) created.value = null;
    return '邀请码已作废';
  });
const removeInvite = (i: InviteItem) =>
  act(`inv:${i.id}`, async () => {
    await api.admin.deleteInvite(i.id);
    return '记录已删除';
  });
const showAllInvites = ref(false);
const invites = computed(() => {
  const all = data.value?.invites ?? [];
  return showAllInvites.value ? all : all.filter((i) => i.state === 'active');
});

// ---------- 用户 ----------
const setRole = (u: UserAdminItem, role: UserRole) =>
  act(`u:${u.key}`, async () => {
    await api.admin.updateUser(u.key, { role });
    return role === 'admin' ? `${u.displayName} 现在是管理员` : `${u.displayName} 已改为成员`;
  });
const setDisabled = (u: UserAdminItem, disabled: boolean) =>
  act(`u:${u.key}`, async () => {
    if (disabled && !confirm(`停用 ${u.displayName}？TA 会立即退出登录，数据保留，可以再启用。`)) return;
    await api.admin.updateUser(u.key, { disabled });
    return disabled ? '已停用' : '已启用';
  });

const tempPw = ref<{ name: string; username: string; password: string } | null>(null);
const resetPassword = (u: UserAdminItem) =>
  act(`u:${u.key}`, async () => {
    if (!confirm(`重置 ${u.displayName} 的密码？TA 的所有设备会退出登录。`)) return;
    const r = await api.admin.resetUserPassword(u.key);
    tempPw.value = { name: u.displayName, username: u.username, password: r.password };
  });
const resetTwoFactor = (u: UserAdminItem) =>
  act(`u:${u.key}`, async () => {
    if (!confirm(`关闭 ${u.displayName} 的两步验证？TA 的所有设备会退出登录，之后只用密码就能登录。\n只在 TA 丢了手机、恢复码也找不到时这样做。`)) return;
    await api.admin.resetUserTwoFactor(u.key);
    return `已关闭 ${u.displayName} 的两步验证`;
  });
const removeUser = (u: UserAdminItem) =>
  act(`u:${u.key}`, async () => {
    const typed = prompt(`删除账号 ${u.displayName}（${u.username}）以及 TA 的观看记录、追剧、通知和推送渠道，无法恢复。\n输入用户名确认：`);
    if (typed === null) return;
    if (typed.trim().toLowerCase() !== u.username) throw new Error('用户名不对，没有删除');
    await api.admin.deleteUser(u.key);
    return `已删除 ${u.displayName}`;
  });

/** 账号第二行：登录情况、谁邀请的、站长的登录方式，空的部分不留分隔点 */
function loginLine(u: UserAdminItem) {
  const parts: string[] = [];
  if (u.lastLoginAt) parts.push(`${ago(u.lastLoginAt)}登录`);
  else if (!u.owner) parts.push('还没登录过');
  if (u.invitedBy) parts.push(`${u.invitedBy} 邀请`);
  if (u.owner && !u.hasPassword) parts.push(data.value?.sitePassword ? '用 SITE_PASSWORD 登录' : '没有设置密码');
  return parts.join(' · ');
}

/** 顶部统计：账号、管理员、30 天内看过东西的人、还能用的邀请码 */
const stats = computed(() => {
  const d = data.value;
  if (!d) return null;
  return {
    users: d.users.length,
    disabled: d.users.filter((u) => u.disabled).length,
    admins: d.users.filter((u) => u.owner || u.role === 'admin').length,
    active30: d.users.filter((u) => u.watch30 > 0).length,
    watch30: d.users.reduce((n, u) => n + u.watch30, 0),
    invites: d.invites.filter((i) => i.state === 'active').length,
    twoFactor: d.users.filter((u) => u.twoFactor).length,
  };
});

/** 观看时长：不到 1 小时显示分钟 */
function hours(sec: number) {
  if (sec < 3600) return `${Math.round(sec / 60)} 分钟`;
  return `${(sec / 3600).toFixed(sec < 36000 ? 1 : 0)} 小时`;
}
</script>

<template>
  <div class="a-page">
    <div class="a-head">
      <div>
        <h1>用户与邀请码</h1>
        <p class="a-sub">用邀请码添加家人朋友。每个人有自己的观看记录、追剧和推送设置；只有管理员能进后台。</p>
      </div>
    </div>

    <p v-if="error" class="error-box">{{ error }}</p>
    <p v-if="toast" class="a-toast" role="status">{{ toast }}</p>
    <p v-if="!data && !error" class="empty">加载中…</p>

    <template v-if="data">
      <div v-if="!data.authRequired" class="notice warn">
        <span class="dot warn" aria-hidden="true"></span>
        <div class="ntext">
          <strong>现在是免密码模式</strong>
          <span class="muted">没有设置 SITE_PASSWORD，站长也没有设置密码：任何能打开网站的人都是站长，没法区分用户。给站长设置密码后就能用邀请码添加别人。</span>
        </div>
        <RouterLink to="/account" class="btn small primary">去设置密码</RouterLink>
      </div>

      <div v-if="stats" class="stat-strip">
        <div class="stat">
          <span class="k">账号</span>
          <span class="v">{{ stats.users }}</span>
          <span class="s">{{ stats.disabled ? `其中 ${stats.disabled} 个已停用` : '全部可用' }}</span>
        </div>
        <div class="stat">
          <span class="k">管理员</span>
          <span class="v">{{ stats.admins }}</span>
          <span class="s">含站长</span>
        </div>
        <div class="stat">
          <span class="k">近 30 天在看</span>
          <span class="v">{{ stats.active30 }}<small> / {{ stats.users }}</small></span>
          <span class="s">合计 {{ hours(stats.watch30) }}</span>
        </div>
        <div class="stat">
          <span class="k">两步验证</span>
          <span class="v" :class="{ ok: stats.twoFactor === stats.users }">{{ stats.twoFactor }}<small> / {{ stats.users }}</small></span>
          <span class="s">开启的账号</span>
        </div>
        <div class="stat">
          <span class="k">可用邀请码</span>
          <span class="v">{{ stats.invites }}</span>
          <span class="s">{{ data.authRequired ? '可以发给别人注册' : '免密码模式下不能邀请' }}</span>
        </div>
      </div>

      <div class="cols">
        <!-- 用户 -->
        <section class="panel col-main" aria-labelledby="u-title">
          <div class="panel-h">
            <h2 id="u-title">账号 <span class="count">{{ data.users.length }}</span></h2>
          </div>
          <ul class="list users panel-b">
            <li v-for="u in data.users" :key="u.key" :class="{ off: u.disabled }">
              <span class="avatar" aria-hidden="true">{{ u.displayName.slice(0, 1).toUpperCase() }}</span>
              <div class="lmain">
                <span class="uline">
                  <strong>{{ u.displayName }}</strong>
                  <span class="faint mono small">@{{ u.username }}</span>
                  <span class="badge" :class="u.owner || u.role === 'admin' ? 'accent' : 'line'">{{ roleText(u) }}</span>
                  <span v-if="u.disabled" class="badge bad">已停用</span>
                  <span v-if="u.twoFactor" class="badge ok" title="开启了两步验证">两步验证</span>
                  <span v-if="u.key === me?.key" class="faint small">（你）</span>
                </span>
                <span v-if="loginLine(u)" class="small" :class="u.owner && !u.hasPassword && !data.sitePassword ? 'warn' : 'faint'">{{ loginLine(u) }}</span>
                <span class="ustats small">
                  <span>近 30 天观看 <b>{{ hours(u.watch30) }}</b></span>
                  <span>追剧 <b class="mono">{{ u.follows }}</b></span>
                  <span>观看记录 <b class="mono">{{ u.history }}</b></span>
                  <span>推送渠道 <b class="mono">{{ u.channels }}</b></span>
                  <span>登录设备 <b class="mono">{{ u.sessions }}</b></span>
                  <span v-if="u.timezone">{{ u.timezone }}</span>
                </span>
              </div>
              <span v-if="editable(u)" class="ops">
                <template v-if="isOwner">
                  <button v-if="u.role === 'user'" type="button" class="btn small ghost" :disabled="busy === `u:${u.key}`" @click="setRole(u, 'admin')">设为管理员</button>
                  <button v-else type="button" class="btn small ghost" :disabled="busy === `u:${u.key}`" @click="setRole(u, 'user')">取消管理员</button>
                </template>
                <button type="button" class="btn small ghost" :disabled="busy === `u:${u.key}`" @click="resetPassword(u)">重置密码</button>
                <button v-if="u.twoFactor" type="button" class="btn small ghost" :disabled="busy === `u:${u.key}`" @click="resetTwoFactor(u)">关闭两步验证</button>
                <button type="button" class="btn small ghost" :disabled="busy === `u:${u.key}`" @click="setDisabled(u, !u.disabled)">{{ u.disabled ? '启用' : '停用' }}</button>
                <button type="button" class="btn small ghost danger" :disabled="busy === `u:${u.key}`" :aria-label="`删除账号 ${u.displayName}`" @click="removeUser(u)">删除</button>
              </span>
              <RouterLink v-else-if="u.key === me?.key" to="/account" class="btn small ghost">我的账号</RouterLink>
            </li>
          </ul>
        </section>

        <!-- 邀请码 -->
        <section class="panel col-side" aria-labelledby="inv-title">
          <div class="panel-h">
            <h2 id="inv-title">邀请码</h2>
            <label class="end check small"><input v-model="showAllInvites" type="checkbox" /> 显示已失效的</label>
          </div>
          <div class="panel-b pad">
          <p v-if="!data.authRequired" class="locked faint small">免密码模式下不能邀请别人——打开网站的人都会是站长。设置站长密码后，这里就能生成邀请码。</p>
          <form v-else class="form" aria-label="生成邀请码" @submit.prevent="createInvite">
            <div class="three">
              <label class="field">
                账号类型
                <select v-model="inviteForm.role" class="input">
                  <option value="user">成员</option>
                  <option value="admin" :disabled="!isOwner">管理员{{ isOwner ? '' : '（仅站长）' }}</option>
                </select>
              </label>
              <label class="field">
                可用次数
                <input v-model.number="inviteForm.maxUses" class="input mono" type="number" min="1" max="100" required />
              </label>
              <label class="field">
                有效期
                <select v-model="inviteForm.expires" class="input">
                  <option value="1">1 天</option>
                  <option value="7">7 天</option>
                  <option value="30">30 天</option>
                  <option value="never">不过期</option>
                </select>
              </label>
            </div>
            <label class="field">
              备注（可选）
              <input v-model="inviteForm.note" class="input" maxlength="40" placeholder="比如：给妈妈" />
            </label>
            <div class="row end">
              <button type="submit" class="btn small primary" :disabled="busy === 'invite'">生成邀请码</button>
            </div>
          </form>

          <div v-if="created" class="created" role="status">
            <p class="small">新的邀请码（把链接发给对方，打开后填写用户名和密码即可）：</p>
            <p class="code mono">{{ created }}</p>
            <div class="row">
              <button type="button" class="btn small" @click="copy(linkOf(created), '注册链接')">复制注册链接</button>
              <button type="button" class="btn small ghost" @click="copy(created, '邀请码')">只复制邀请码</button>
            </div>
          </div>

          <ul class="list">
            <li v-for="i in invites" :key="i.id" :class="{ off: i.state !== 'active' }">
              <div class="lmain">
                <span><span class="mono">{{ i.code }}</span><span v-if="i.note" class="faint"> · {{ i.note }}</span></span>
                <span class="faint small">
                  {{ i.role === 'admin' ? '管理员 · ' : '' }}已用 {{ i.uses }}/{{ i.maxUses }} ·
                  {{ i.expiresAt ? (i.state === 'expired' ? '已过期' : `${new Date(i.expiresAt).toLocaleDateString('zh-CN')} 前有效`) : '不过期' }}
                  <template v-if="i.createdBy"> · {{ i.createdBy }} 创建</template>
                </span>
                <span v-if="i.users.length" class="small muted">注册：{{ i.users.join('、') }}</span>
              </div>
              <span class="badge" :class="i.state === 'active' ? 'ok' : 'line'">{{ STATE_TEXT[i.state] }}</span>
              <span class="ops">
                <button v-if="i.state === 'active'" type="button" class="btn small ghost" @click="copy(linkOf(i.code), '注册链接')">复制链接</button>
                <button v-if="i.state === 'active'" type="button" class="btn small ghost danger" :disabled="busy === `inv:${i.id}`" @click="revoke(i)">作废</button>
                <button v-else type="button" class="btn small ghost" :disabled="busy === `inv:${i.id}`" :aria-label="`删除邀请码记录 ${i.code}`" @click="removeInvite(i)">删除</button>
              </span>
            </li>
            <li v-if="!invites.length && (data.authRequired || showAllInvites)" class="faint small">{{ showAllInvites ? '还没有生成过邀请码' : '没有可用的邀请码' }}</li>
          </ul>
          </div>
        </section>
      </div>
    </template>

    <div v-if="tempPw" class="backdrop" @click.self="tempPw = null">
      <div class="dialog card" role="dialog" aria-modal="true" aria-labelledby="pw-title">
        <h2 id="pw-title">{{ tempPw.name }} 的新密码</h2>
        <p class="faint small">这个密码只显示这一次。发给对方后，请 TA 登录后在“账号”里改成自己的密码。</p>
        <p class="small">用户名 <span class="mono">{{ tempPw.username }}</span></p>
        <p class="code mono">{{ tempPw.password }}</p>
        <div class="row end">
          <button type="button" class="btn small" @click="copy(tempPw.password, '密码')">复制密码</button>
          <button type="button" class="btn small primary" @click="tempPw = null">完成</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ntext { display: grid; gap: 2px; flex: 1 1 420px; }
.notice { align-items: center; flex-wrap: wrap; }
.locked { padding: 12px 14px; border-radius: 8px; border: 1px dashed var(--line); }
.pad { display: grid; gap: 12px; }
.pad p { margin: 0; }
.small { font-size: 13px; }
.form { display: grid; gap: 12px; }
.field { display: grid; gap: 6px; font-size: 13px; color: var(--text-2); }
.three { display: grid; grid-template-columns: 1fr 90px 1fr; gap: 10px; }
.row { display: flex; gap: 8px; flex-wrap: wrap; }
.row.end { justify-content: flex-end; align-items: center; }
.check { display: inline-flex; align-items: center; gap: 6px; color: var(--text-2); cursor: pointer; font-weight: 400; }
.created { display: grid; gap: 8px; padding: 14px 16px; border-radius: var(--radius); background: var(--accent-soft); border: 1px solid var(--accent-border); }
.code { font-size: 20px; letter-spacing: 0.06em; color: var(--accent); user-select: all; word-break: break-all; }
.list { list-style: none; margin: 0; display: grid; }
.list:not(.panel-b) { padding: 0; }
.list li { display: flex; align-items: center; gap: 10px 12px; padding: 13px 0; border-top: 1px solid var(--row-line); flex-wrap: wrap; }
.list li:first-child { border-top: 0; }
.list li.off .lmain { opacity: 0.6; }
.users.panel-b { padding-top: 4px; padding-bottom: 4px; }
.lmain { flex: 1 1 200px; min-width: 0; display: grid; gap: 3px; }
.uline { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; }
.ustats { display: flex; flex-wrap: wrap; gap: 2px 14px; color: var(--text-3); }
.ustats b { color: var(--text-2); font-weight: 500; }
.warn { color: var(--warn); }
.ops { display: flex; gap: 4px; flex-wrap: wrap; }
.users li { align-items: flex-start; }
.users .ops, .users li > .btn { align-self: center; }
.avatar { flex: none; width: 36px; height: 36px; border-radius: 999px; display: grid; place-items: center; background: var(--accent-soft); border: 1px solid var(--accent-border); color: var(--accent); font-weight: 700; }
.backdrop { position: fixed; inset: 0; z-index: 70; background: rgb(0 0 0 / 0.65); backdrop-filter: blur(6px); display: grid; place-items: center; padding: 20px; }
.dialog { width: min(420px, 100%); padding: 24px; display: grid; gap: 12px; border-radius: var(--r-lg); box-shadow: var(--shadow-lg), var(--rim); }
.dialog h2 { margin: 0; font-size: 18px; }
.dialog p { margin: 0; }
</style>
