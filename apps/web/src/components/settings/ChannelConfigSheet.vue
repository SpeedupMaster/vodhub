<script setup lang="ts">
import type { PushChannelInfo, PushChannelKind, PushSetup } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { CHANNEL_NAME, channelItemState } from '../../lib/pushSettings.ts';
import { canShowIosInstall, openInstallGuide } from '../../lib/pwa.ts';
import { ago } from '../../lib/time.ts';

export type NoteState = { ok: boolean; text: string } | undefined;

const props = defineProps<{
  kind: PushChannelKind | null;
  setup: PushSetup | null;
  isAdmin: boolean;
  canPush: boolean;
  thisEndpoint: string | null;
  tgBind: { code: string; link: string } | null;
  busy: Record<string, boolean>;
  notes: Record<string, NoteState>;
}>();

const emit = defineEmits<{
  close: [];
  enablePush: [];
  disablePush: [];
  saveTelegramToken: [token: string | null];
  startTelegramBind: [];
  finishTelegramBind: [];
  addUrl: [kind: 'bark' | 'webhook', url: string];
  addEmail: [addr: string];
  verifyEmail: [channel: PushChannelInfo, code: string];
  resendEmail: [channel: PushChannelInfo];
  testChannel: [channel: PushChannelInfo];
  toggleChannel: [channel: PushChannelInfo];
  removeChannel: [channel: PushChannelInfo];
}>();

const tgToken = ref('');
const urlInput = ref('');
const emailInput = ref('');
const codes = reactive<Record<number, string>>({});
/** 内联二次确认删除中的渠道 id（替代浏览器原生 confirm） */
const confirmDeleteId = ref<number | null>(null);
/** 内联二次确认更换 Telegram Bot */
const confirmReplaceBot = ref(false);

watch(
  () => props.kind,
  () => {
    confirmDeleteId.value = null;
    confirmReplaceBot.value = false;
    tgToken.value = '';
    urlInput.value = '';
    emailInput.value = '';
  },
);

const items = computed(() => {
  if (!props.kind || !props.setup) return [];
  return props.setup.channels.filter((c) => c.kind === props.kind);
});

const title = computed(() => (props.kind ? `${CHANNEL_NAME[props.kind]} 管理` : ''));

const subtitle = computed(() => {
  switch (props.kind) {
    case 'webpush':
      return '电脑和安卓浏览器直接可用；iPhone 需先添加到主屏幕。';
    case 'telegram':
      return props.setup?.telegram.configured
        ? `通过站长配置的 @${props.setup.telegram.botUsername} 推送`
        : props.isAdmin
          ? '在 Telegram 找 @BotFather 创建 Bot，Token 加密保存、全站共用。'
          : '站长配置好 Telegram Bot 后即可在这里两步绑定。';
    case 'bark':
      return '在 iPhone 的 Bark App 里复制推送地址，形如 https://api.day.app/你的Key';
    case 'webhook':
      return '支持企微 / 钉钉 / 飞书群机器人、Server酱、PushPlus；地址可用 {title} {body} {url}（GET），否则 POST JSON。';
    case 'email':
      return props.setup?.email.configured
        ? '适合不常用手机推送的人；每日汇总每天最多一封。验证过的邮箱也能用来找回密码。'
        : '配置 SMTP 后最多可添加 3 个邮箱，验证过的邮箱也能用来找回密码。';
    default:
      return '';
  }
});

const itemState = (c: PushChannelInfo) => channelItemState(c, ago);

function submitToken() {
  const token = tgToken.value.trim();
  if (!token) return;
  emit('saveTelegramToken', token);
  tgToken.value = '';
}

function submitUrl() {
  if (props.kind !== 'bark' && props.kind !== 'webhook') return;
  const val = urlInput.value.trim();
  if (!val) return;
  emit('addUrl', props.kind, val);
  urlInput.value = '';
}

function submitEmail() {
  const val = emailInput.value.trim();
  if (!val) return;
  emit('addEmail', val);
  emailInput.value = '';
}

function submitVerify(c: PushChannelInfo) {
  const code = (codes[c.id] ?? '').trim();
  if (code.length !== 6) return;
  emit('verifyEmail', c, code);
  codes[c.id] = '';
}

function confirmRemove(c: PushChannelInfo) {
  confirmDeleteId.value = null;
  emit('removeChannel', c);
}

function confirmClearBot() {
  confirmReplaceBot.value = false;
  emit('saveTelegramToken', null);
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && props.kind) emit('close');
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <Teleport to="body">
    <div v-if="kind && setup" class="cs-backdrop" @click.self="emit('close')">
      <section class="cs-card" role="dialog" aria-modal="true" :aria-label="title">
        <div class="grabber" aria-hidden="true" />

        <div class="cs-head">
          <div class="cs-head-text">
            <h2 class="title-serif">{{ title }}</h2>
            <p class="cs-sub">{{ subtitle }}</p>
          </div>
          <button type="button" class="btn ghost small" aria-label="关闭渠道设置" @click="emit('close')">✕</button>
        </div>

        <!-- 浏览器推送 -->
        <template v-if="kind === 'webpush'">
          <div class="cs-action-bar">
            <div class="cs-action-info">
              <b>当前设备</b>
              <span v-if="!canPush" class="warn">当前浏览器或连接不支持（需要 HTTPS 或 localhost 访问）</span>
              <span v-else-if="thisEndpoint" class="ok">本机已开启浏览器推送</span>
              <span v-else class="faint">点击右侧按钮授权并开启本机推送</span>
            </div>
            <button v-if="canPush && !thisEndpoint" type="button" class="btn small primary" :disabled="busy.webpush" @click="emit('enablePush')">
              在这台设备开启
            </button>
            <button v-else-if="canPush" type="button" class="btn small" :disabled="busy.webpush" @click="emit('disablePush')">
              关闭这台设备
            </button>
            <button v-else-if="canShowIosInstall" type="button" class="btn small primary" @click="openInstallGuide(true)">
              添加到主屏幕
            </button>
          </div>

          <ul v-if="items.length" class="cs-list">
            <li v-for="c in items" :key="c.id" class="cs-item">
              <div class="cs-item-row">
                <div class="cs-item-main">
                  <span class="cs-item-name">{{ c.name }}</span>
                  <span class="cs-item-state" :class="itemState(c).cls">{{ itemState(c).text }}</span>
                </div>
                <div class="cs-item-ops">
                  <button type="button" class="btn small ghost" :disabled="busy[`ch${c.id}`]" @click="emit('testChannel', c)">测试</button>
                  <button type="button" class="btn small ghost danger" @click="confirmDeleteId = c.id">删除</button>
                </div>
              </div>
              <div v-if="confirmDeleteId === c.id" class="cs-confirm">
                <span>确认删除设备「{{ c.name }}」？</span>
                <div class="cs-confirm-ops">
                  <button type="button" class="btn small ghost" @click="confirmDeleteId = null">取消</button>
                  <button type="button" class="btn small danger" :disabled="busy[`ch${c.id}`]" @click="confirmRemove(c)">确认删除</button>
                </div>
              </div>
              <p v-if="notes[`ch${c.id}`]" class="cs-note" :class="notes[`ch${c.id}`]!.ok ? 'ok' : 'bad'" role="status">{{ notes[`ch${c.id}`]!.text }}</p>
            </li>
          </ul>
          <p v-else class="cs-empty">还没有已开启浏览器推送的设备。</p>
          <p v-if="notes.webpush" class="cs-note" :class="notes.webpush.ok ? 'ok' : 'bad'" role="status">{{ notes.webpush.text }}</p>
        </template>

        <!-- Telegram -->
        <template v-else-if="kind === 'telegram'">
          <form v-if="!setup.telegram.configured && isAdmin" class="cs-form" @submit.prevent="submitToken">
            <label class="sr-only" for="cs-tg-token">Telegram Bot Token</label>
            <input
              id="cs-tg-token"
              v-model="tgToken"
              class="input mono"
              placeholder="123456:ABC-DEF…"
              autocomplete="off"
              spellcheck="false"
            />
            <button type="submit" class="btn primary" :disabled="!tgToken.trim() || busy.telegram">连接 Bot</button>
          </form>

          <p v-else-if="!setup.telegram.configured" class="cs-empty">站长尚未配置 Telegram Bot，配置完成后即可在此绑定。</p>

          <template v-else>
            <div class="cs-action-bar">
              <div class="cs-action-info">
                <b>已接入 @{{ setup.telegram.botUsername }}</b>
                <span class="faint">全站共用此 Bot，个人绑定后即可收新集提醒</span>
              </div>
              <div class="cs-item-ops">
                <button v-if="isAdmin && !confirmReplaceBot" type="button" class="btn small ghost" :disabled="busy.telegram" @click="confirmReplaceBot = true">
                  更换 Bot
                </button>
                <button v-if="!tgBind" type="button" class="btn small primary" :disabled="busy.telegram" @click="emit('startTelegramBind')">
                  {{ items.length ? '再绑定一个' : '绑定 Telegram' }}
                </button>
              </div>
            </div>

            <div v-if="confirmReplaceBot" class="cs-confirm">
              <span>移除当前 Bot 后需重新填 Token，确认更换？</span>
              <div class="cs-confirm-ops">
                <button type="button" class="btn small ghost" @click="confirmReplaceBot = false">取消</button>
                <button type="button" class="btn small danger" :disabled="busy.telegram" @click="confirmClearBot">确认更换</button>
              </div>
            </div>

            <div v-if="tgBind" class="cs-bind">
              <p>
                1. 打开 <a :href="tgBind.link" target="_blank" rel="noopener" class="link">@{{ setup.telegram.botUsername }}</a> 并点「开始」（或发送 <code>/start {{ tgBind.code }}</code>）<br />
                2. 回到这里点「完成绑定」。绑定码 15 分钟内有效。
              </p>
              <div class="cs-bind-ops">
                <a :href="tgBind.link" target="_blank" rel="noopener" class="btn small">打开 Telegram</a>
                <button type="button" class="btn small primary" :disabled="busy.telegram" @click="emit('finishTelegramBind')">完成绑定</button>
              </div>
            </div>

            <ul v-if="items.length" class="cs-list">
              <li v-for="c in items" :key="c.id" class="cs-item">
                <div class="cs-item-row">
                  <div class="cs-item-main">
                    <span class="cs-item-name">{{ c.summary }}</span>
                    <span class="cs-item-state" :class="itemState(c).cls">{{ itemState(c).text }}</span>
                  </div>
                  <div class="cs-item-ops">
                    <button type="button" class="btn small ghost" :disabled="busy[`ch${c.id}`]" @click="emit('testChannel', c)">测试</button>
                    <button type="button" class="btn small ghost danger" @click="confirmDeleteId = c.id">解绑</button>
                  </div>
                </div>
                <div v-if="confirmDeleteId === c.id" class="cs-confirm">
                  <span>确认解除绑定「{{ c.summary }}」？</span>
                  <div class="cs-confirm-ops">
                    <button type="button" class="btn small ghost" @click="confirmDeleteId = null">取消</button>
                    <button type="button" class="btn small danger" :disabled="busy[`ch${c.id}`]" @click="confirmRemove(c)">确认解绑</button>
                  </div>
                </div>
                <p v-if="notes[`ch${c.id}`]" class="cs-note" :class="notes[`ch${c.id}`]!.ok ? 'ok' : 'bad'" role="status">{{ notes[`ch${c.id}`]!.text }}</p>
              </li>
            </ul>
          </template>
          <p v-if="notes.telegram" class="cs-note" :class="notes.telegram.ok ? 'ok' : 'bad'" role="status">{{ notes.telegram.text }}</p>
        </template>

        <!-- Bark / Webhook -->
        <template v-else-if="kind === 'bark' || kind === 'webhook'">
          <ul v-if="items.length" class="cs-list">
            <li v-for="c in items" :key="c.id" class="cs-item">
              <div class="cs-item-row">
                <div class="cs-item-main">
                  <span class="cs-item-name mono" :class="{ off: !c.enabled }">{{ c.summary }}</span>
                  <span class="cs-item-state" :class="itemState(c).cls">{{ itemState(c).text }}</span>
                </div>
                <div class="cs-item-ops">
                  <button v-if="c.enabled" type="button" class="btn small ghost" :disabled="busy[`ch${c.id}`]" @click="emit('testChannel', c)">测试</button>
                  <button type="button" class="btn small ghost" :disabled="busy[`ch${c.id}`]" @click="emit('toggleChannel', c)">{{ c.enabled ? '停用' : '启用' }}</button>
                  <button type="button" class="btn small ghost danger" @click="confirmDeleteId = c.id">删除</button>
                </div>
              </div>
              <div v-if="confirmDeleteId === c.id" class="cs-confirm">
                <span>确认删除这条 {{ CHANNEL_NAME[kind] }} 地址？</span>
                <div class="cs-confirm-ops">
                  <button type="button" class="btn small ghost" @click="confirmDeleteId = null">取消</button>
                  <button type="button" class="btn small danger" :disabled="busy[`ch${c.id}`]" @click="confirmRemove(c)">确认删除</button>
                </div>
              </div>
              <p v-if="notes[`ch${c.id}`]" class="cs-note" :class="notes[`ch${c.id}`]!.ok ? 'ok' : 'bad'" role="status">{{ notes[`ch${c.id}`]!.text }}</p>
            </li>
          </ul>
          <p v-else class="cs-empty">还没有添加 {{ CHANNEL_NAME[kind] }} 地址。</p>

          <form class="cs-form" @submit.prevent="submitUrl">
            <label class="sr-only" :for="`cs-url-${kind}`">{{ CHANNEL_NAME[kind] }} 地址</label>
            <input
              :id="`cs-url-${kind}`"
              v-model="urlInput"
              class="input mono"
              :placeholder="kind === 'bark' ? 'https://api.day.app/你的Key' : 'https://…'"
              autocomplete="off"
              spellcheck="false"
            />
            <button type="submit" class="btn primary" :disabled="!urlInput.trim() || busy[kind]">添加</button>
          </form>
          <p v-if="notes[kind]" class="cs-note" :class="notes[kind]!.ok ? 'ok' : 'bad'" role="status">{{ notes[kind]!.text }}</p>
        </template>

        <!-- 邮件 -->
        <template v-else-if="kind === 'email'">
          <div v-if="!setup.email.configured" class="cs-action-bar">
            <div class="cs-action-info">
              <b>邮件服务（SMTP）未配置</b>
              <span v-if="isAdmin" class="faint">请先在后台「系统与备份」里填写 SMTP 信息</span>
              <span v-else class="faint">需由站长先配置 SMTP 后才可添加邮箱</span>
            </div>
            <RouterLink v-if="isAdmin" to="/admin/system" class="btn small primary" @click="emit('close')">前往配置 →</RouterLink>
          </div>

          <ul v-if="items.length" class="cs-list">
            <li v-for="c in items" :key="c.id" class="cs-item">
              <div class="cs-item-row">
                <div class="cs-item-main">
                  <span class="cs-item-name" :class="{ off: !c.enabled }">{{ c.summary }}</span>
                  <span class="cs-item-state" :class="itemState(c).cls">{{ itemState(c).text }}</span>
                </div>
                <div class="cs-item-ops">
                  <template v-if="c.verified">
                    <button v-if="c.enabled" type="button" class="btn small ghost" :disabled="busy[`ch${c.id}`] || !setup.email.configured" @click="emit('testChannel', c)">
                      测试
                    </button>
                    <button type="button" class="btn small ghost" :disabled="busy[`ch${c.id}`]" @click="emit('toggleChannel', c)">
                      {{ c.enabled ? '停用' : '启用' }}
                    </button>
                  </template>
                  <button type="button" class="btn small ghost danger" @click="confirmDeleteId = c.id">删除</button>
                </div>
              </div>

              <form v-if="!c.verified" class="cs-verify" @submit.prevent="submitVerify(c)">
                <label class="sr-only" :for="`cs-code-${c.id}`">{{ c.summary }} 的验证码</label>
                <input
                  :id="`cs-code-${c.id}`"
                  v-model="codes[c.id]"
                  class="input sm mono cs-code"
                  inputmode="numeric"
                  autocomplete="one-time-code"
                  maxlength="6"
                  placeholder="6 位验证码"
                />
                <button type="submit" class="btn small primary" :disabled="busy[`ch${c.id}`] || (codes[c.id] ?? '').trim().length !== 6">验证</button>
                <button type="button" class="btn small ghost" :disabled="busy[`ch${c.id}`] || !setup.email.configured" @click="emit('resendEmail', c)">重新发送</button>
              </form>

              <div v-if="confirmDeleteId === c.id" class="cs-confirm">
                <span>确认删除邮箱「{{ c.summary }}」？</span>
                <div class="cs-confirm-ops">
                  <button type="button" class="btn small ghost" @click="confirmDeleteId = null">取消</button>
                  <button type="button" class="btn small danger" :disabled="busy[`ch${c.id}`]" @click="confirmRemove(c)">确认删除</button>
                </div>
              </div>
              <p v-if="notes[`ch${c.id}`]" class="cs-note" :class="notes[`ch${c.id}`]!.ok ? 'ok' : 'bad'" role="status">{{ notes[`ch${c.id}`]!.text }}</p>
            </li>
          </ul>

          <form v-if="setup.email.configured" class="cs-form" @submit.prevent="submitEmail">
            <label class="sr-only" for="cs-email-addr">邮箱地址</label>
            <input
              id="cs-email-addr"
              v-model="emailInput"
              class="input"
              type="email"
              placeholder="you@example.com"
              autocomplete="email"
              spellcheck="false"
            />
            <button type="submit" class="btn primary" :disabled="!emailInput.trim() || busy.email">添加邮箱</button>
          </form>
          <p v-if="notes.email" class="cs-note" :class="notes.email.ok ? 'ok' : 'bad'" role="status">{{ notes.email.text }}</p>
        </template>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.cs-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgb(var(--bg-rgb) / 0.72);
  backdrop-filter: blur(6px);
  display: grid;
  place-items: center;
  padding: 20px;
}
.cs-card {
  width: 100%;
  max-width: 520px;
  border-radius: var(--r-lg);
  background: var(--surface);
  border: 1px solid var(--line-strong);
  box-shadow: var(--shadow-lg), var(--rim);
  padding: 20px 22px 22px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-height: 84vh;
  overflow-y: auto;
}
.grabber {
  display: none;
  width: 38px;
  height: 4px;
  border-radius: 99px;
  background: var(--line-strong);
  margin: 0 auto 2px;
}
.cs-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.cs-head-text { min-width: 0; }
.cs-head h2 { margin: 0; font-size: 19px; line-height: 1.3; }
.cs-sub { margin: 4px 0 0; font-size: 13px; color: var(--text-3); line-height: 1.5; }

.cs-action-bar {
  padding: 12px 14px;
  border-radius: var(--radius);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.cs-action-info { display: grid; gap: 2px; min-width: 0; }
.cs-action-info b { font-size: 14px; }
.cs-action-info span { font-size: 12.5px; }

.cs-list {
  list-style: none;
  margin: 0;
  padding: 0;
  border-radius: var(--radius);
  border: 1px solid var(--line-soft);
  background: var(--surface-0);
  overflow: hidden;
}
.cs-item {
  padding: 11px 13px;
  display: grid;
  gap: 8px;
}
.cs-item + .cs-item { border-top: 1px solid var(--line-soft); }
.cs-item-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.cs-item-main { flex: 1 1 200px; min-width: 0; display: grid; gap: 2px; }
.cs-item-name { font-size: 13.5px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cs-item-name.off { color: var(--text-3); }
.cs-item-state { font-size: 12px; }
.cs-item-ops { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

.cs-confirm {
  padding: 9px 11px;
  border-radius: var(--r-xs);
  background: var(--bad-soft);
  border: 1px solid rgb(240 110 110 / 0.34);
  color: var(--bad-text);
  font-size: 12.5px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.cs-confirm-ops { display: flex; align-items: center; gap: 6px; }

.cs-form { display: flex; gap: 8px; }
.cs-form .input { flex: 1; min-width: 0; }

.cs-verify { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.cs-code { width: 118px; flex: none; letter-spacing: 0.14em; }

.cs-bind {
  padding: 12px 14px;
  border-radius: var(--radius);
  background: var(--surface-0);
  border: 1px solid var(--accent-border);
  display: grid;
  gap: 10px;
  font-size: 13px;
  color: var(--text-2);
}
.cs-bind p { margin: 0; line-height: 1.6; }
.cs-bind-ops { display: flex; gap: 8px; flex-wrap: wrap; }

.cs-empty { margin: 0; font-size: 13px; color: var(--text-3); }
.cs-note { margin: 0; font-size: 12.5px; }
.ok { color: var(--ok-text); }
.warn { color: var(--warn); }
.bad { color: var(--bad-text); }
.muted { color: var(--text-3); }

@media (max-width: 640px) {
  .cs-backdrop {
    display: flex;
    align-items: flex-end;
    padding: 0;
  }
  .cs-card {
    max-width: none;
    border-radius: 20px 20px 0 0;
    border-left: 0;
    border-right: 0;
    border-bottom: 0;
    padding: 10px 16px calc(20px + env(safe-area-inset-bottom, 0px));
    max-height: 85vh;
  }
  .grabber { display: block; }
  .cs-form { flex-direction: column; }
  .cs-form .btn { width: 100%; }
}
</style>
