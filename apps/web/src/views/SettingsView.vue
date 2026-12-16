<script setup lang="ts">
import type { NotificationItem, NotifyPrefs, PushChannelInfo, PushChannelKind, PushSetup } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { onBeforeRouteLeave } from 'vue-router';
import { api } from '../api.ts';
import MyTabs from '../components/MyTabs.vue';
import ChannelConfigSheet, { type NoteState } from '../components/settings/ChannelConfigSheet.vue';
import PushRulesSection from '../components/settings/PushRulesSection.vue';
import { useMediaQuery } from '../composables/useMediaQuery.ts';
import { buildSummaryParts, CHANNEL_NAME, channelItemState, diffPrefs } from '../lib/pushSettings.ts';
import { canShowIosInstall, openInstallGuide } from '../lib/pwa.ts';
import { isAdmin } from '../lib/session.ts';
import { ago } from '../lib/time.ts';
import { currentEndpoint, disableWebPush, enableWebPush, pushSupported } from '../lib/webpush.ts';

const setup = ref<PushSetup | null>(null);
const prefs = ref<NotifyPrefs | null>(null);
const recent = ref<NotificationItem[] | null>(null);
const error = ref('');
const saved = ref(false);
const saving = ref(false);

/** 每个渠道自己的状态提示 */
const notes = reactive<Record<string, NoteState>>({});
const busy = reactive<Record<string, boolean>>({});
const tgBind = ref<{ code: string; link: string } | null>(null);
const thisEndpoint = ref<string | null>(null);
const canPush = pushSupported();

/** 当前打开的配置弹窗/抽屉渠道 */
const activeChannel = ref<PushChannelKind | null>(null);

/** 移动端分段切换（≤ 640px，对应 mob-a-cinema） */
type MobileTab = 'channels' | 'rules' | 'log';
const mobTab = ref<MobileTab>('channels');
const isMobile = useMediaQuery('(max-width: 640px)');

async function load() {
  try {
    setup.value = await api.push.setup();
    prefs.value = { ...setup.value.prefs };
    thisEndpoint.value = await currentEndpoint().catch(() => null);
    tick();
  } catch (e) {
    error.value = (e as Error).message;
  }
  void loadRecent();
}

async function loadRecent() {
  try {
    recent.value = (await api.notifications()).items.slice(0, 5);
  } catch {
    recent.value = [];
  }
}

onMounted(() => {
  window.addEventListener('beforeunload', beforeUnload);
  void load();
});

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', beforeUnload);
  clearInterval(clock);
});

async function refreshChannels() {
  try {
    const fresh = await api.push.setup();
    if (setup.value) setup.value = { ...fresh, prefs: setup.value.prefs };
    thisEndpoint.value = await currentEndpoint().catch(() => null);
  } catch {
    // 保持当前展示
  }
}

const byKind = (k: PushChannelKind) => setup.value?.channels.filter((c) => c.kind === k) ?? [];

async function act(key: string, fn: () => Promise<string | void>, reload = true) {
  busy[key] = true;
  notes[key] = undefined;
  try {
    const msg = await fn();
    if (msg) notes[key] = { ok: true, text: msg };
  } catch (e) {
    notes[key] = { ok: false, text: (e as Error).message };
  } finally {
    if (reload) await refreshChannels();
    busy[key] = false;
  }
}

const testInbox = () =>
  act(
    'inbox',
    async () => {
      await api.push.testInbox();
      void loadRecent();
      return '已发送，点右上角顶栏铃铛即可查看';
    },
    false,
  );

function testChannel(c: PushChannelInfo) {
  return act(`ch${c.id}`, async () => {
    const r = await api.push.testChannel(c.id);
    if (!r.ok) throw new Error(r.error ?? '发送失败');
    return '测试消息已发送';
  });
}

const usable = computed(
  () =>
    setup.value?.channels.filter(
      (c) => c.enabled && c.verified && (c.kind !== 'email' || setup.value?.email.configured),
    ) ?? [],
);

const testAll = () =>
  act('all', async () => {
    await api.push.testInbox();
    const fails: string[] = [];
    for (const c of usable.value) {
      const r = await api.push.testChannel(c.id).catch((e: Error) => ({ ok: false, error: e.message }));
      if (!r.ok) fails.push(c.kind === 'webpush' ? c.name : CHANNEL_NAME[c.kind]);
    }
    void loadRecent();
    if (fails.length) throw new Error(`${fails.join('、')} 发送失败，点对应渠道卡片查看原因`);
    return usable.value.length
      ? `已发到站内信和 ${usable.value.length} 个启用渠道`
      : '已发到站内信（暂未启用其他渠道）';
  });

const toggleChannel = (c: PushChannelInfo) =>
  act(`ch${c.id}`, async () => void (await api.push.updateChannel(c.id, { enabled: !c.enabled })));
const removeChannel = (c: PushChannelInfo) => act(`ch${c.id}`, async () => void (await api.push.deleteChannel(c.id)));

const addUrl = (kind: 'bark' | 'webhook', url: string) =>
  act(kind, async () => {
    await api.push.addChannel(kind, url);
    return '已添加，可以点「测试」验证是否送达';
  });

const addEmail = (addr: string) =>
  act('email', async () => {
    const c = await api.push.addEmail(addr);
    if (c.verified) return '这个邮箱已经验证过了';
    return c.lastError ? undefined : '验证码已发到该邮箱，填进下方输入框完成验证';
  });

const verifyEmail = (c: PushChannelInfo, code: string) =>
  act(`ch${c.id}`, async () => {
    await api.push.verifyEmail(c.id, code);
    return '验证成功：可以收到邮件提醒，也能用来找回密码';
  });

const resendEmail = (c: PushChannelInfo) =>
  act(`ch${c.id}`, async () => (await api.push.resendEmail(c.id), '已重新发送验证码'));

const enablePush = () =>
  act('webpush', async () => {
    await enableWebPush(setup.value!.webpush.publicKey);
    return '这台设备已开启浏览器推送';
  });

const disablePush = () =>
  act('webpush', async () => {
    await disableWebPush();
    return '这台设备已关闭浏览器推送';
  });

const saveToken = (token: string | null) =>
  act('telegram', async () => {
    const r = await api.push.setTelegramToken(token);
    if (!r.configured) tgBind.value = null;
    return r.configured ? `已连接 @${r.botUsername}` : '已移除 Bot';
  });

const startBind = () =>
  act(
    'telegram',
    async () => {
      tgBind.value = await api.push.telegramBind();
    },
    false,
  );

const finishBind = () =>
  act('telegram', async () => {
    await api.push.telegramFinish();
    tgBind.value = null;
    return '绑定成功，Telegram 里应该收到了一条确认消息';
  });

// ---------------------------------------------------------------- 规则与保存栏

const changes = computed(() => (prefs.value && setup.value ? diffPrefs(prefs.value, setup.value.prefs) : []));
const dirty = computed(() => changes.value.length > 0);

async function save() {
  if (!prefs.value) return;
  saving.value = true;
  saved.value = false;
  error.value = '';
  try {
    prefs.value = await api.push.savePrefs(prefs.value);
    if (setup.value) setup.value.prefs = { ...prefs.value };
    saved.value = true;
    setTimeout(() => (saved.value = false), 2500);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}

function reset() {
  if (setup.value) prefs.value = { ...setup.value.prefs };
  error.value = '';
}

onBeforeRouteLeave(() => !dirty.value || confirm('推送规则还没保存，离开会丢掉这些改动。'));
const beforeUnload = (e: BeforeUnloadEvent) => {
  if (dirty.value) e.preventDefault();
};

// ---------------------------------------------------------------- 免打扰时间轴与实时预览

const nowMin = ref(0);
function tick() {
  const tz = setup.value?.timezone;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: tz || undefined,
    }).formatToParts(new Date());
    const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
    const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
    nowMin.value = h * 60 + m;
  } catch {
    const d = new Date();
    nowMin.value = d.getHours() * 60 + d.getMinutes();
  }
}
tick();
const clock = setInterval(tick, 30_000);

// ---------------------------------------------------------------- 6 渠道状态摘要

function countState(kind: 'bark' | 'webhook' | 'email', unit: string) {
  const list = byKind(kind);
  if (!list.length) return { cls: 'muted' as const, text: '未添加', active: false };
  const on = list.filter((c) => c.enabled && c.verified).length;
  const hasWarn = list.some((c) => !c.verified || (c.enabled && c.lastError));
  return {
    cls: hasWarn ? ('warn' as const) : on ? ('ok' as const) : ('muted' as const),
    text: `${list.length} 个${unit}${on ? '' : hasWarn ? ' · 需处理' : ' · 已停用'}`,
    active: on > 0,
  };
}

const webpushState = computed(() => {
  const list = byKind('webpush');
  if (!list.length) return { cls: 'muted' as const, text: canPush ? '未开启' : '不支持', active: false };
  const warn = list.some((c) => c.lastError);
  return { cls: warn ? ('warn' as const) : ('ok' as const), text: `${list.length} 台设备`, active: true };
});

const tgState = computed(() => {
  const list = byKind('telegram');
  if (list.length) {
    const warn = list.some((c) => c.lastError);
    return { cls: warn ? ('warn' as const) : ('ok' as const), text: `已绑定 ${list.length}`, active: true };
  }
  if (setup.value?.telegram.configured) return { cls: 'muted' as const, text: '未绑定', active: false };
  return { cls: 'muted' as const, text: '未配置 Bot', active: false };
});

const barkState = computed(() => countState('bark', '地址'));
const webhookState = computed(() => countState('webhook', '地址'));
const emailState = computed(() =>
  setup.value?.email.configured || byKind('email').length
    ? countState('email', '邮箱')
    : { cls: 'muted' as const, text: '未配置 SMTP', active: false },
);

const inUseCount = computed(() => 1 + new Set(usable.value.map((c) => c.kind)).size);
const summary = computed(() => (prefs.value ? buildSummaryParts(prefs.value, inUseCount.value) : null));

function firstChannelFoot(kind: PushChannelKind, fallback: string): string {
  const list = byKind(kind);
  if (!list.length) return fallback;
  const first = list[0]!;
  const st = channelItemState(first, ago);
  return list.length > 1 ? `${first.name || first.summary} 等 ${list.length} 项` : st.text;
}

function openChannel(kind: PushChannelKind) {
  activeChannel.value = kind;
}
</script>

<template>
  <div class="container page" :class="{ 'has-bar': dirty || saved }">
    <!-- 与 FollowingView 一致的页头 -->
    <div class="head">
      <div class="title">
        <h1 class="title-serif">推送设置</h1>
        <span v-if="summary" class="summary">
          <b>{{ summary.count }}</b> 个渠道在线 · {{ summary.modeText }} · {{ summary.quietText }}
        </span>
      </div>
      <MyTabs />
    </div>

    <p v-if="error && !setup" class="error-box">{{ error }}</p>
    <p v-else-if="!setup || !prefs" class="empty">加载中…</p>

    <template v-else>
      <!-- 与追剧页「本周动态条」同构的单行通道状态条 -->
      <section class="ticker" aria-label="推送通道状态总览">
        <span class="ticker-label">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
            <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
          </svg>
          通道状态
        </span>
        <div class="ticker-chips">
          <button type="button" class="ticker-chip ok" @click="testInbox"><i class="dot" />站内信 · 始终开启</button>
          <button
            type="button"
            class="ticker-chip"
            :class="webpushState.active ? 'hot' : webpushState.cls"
            @click="openChannel('webpush')"
          >
            <i class="dot" />浏览器推送 · {{ webpushState.text }}
          </button>
          <button type="button" class="ticker-chip" :class="tgState.active ? 'ok' : tgState.cls" @click="openChannel('telegram')">
            <i class="dot" />Telegram · {{ tgState.text }}
          </button>
          <button type="button" class="ticker-chip" :class="barkState.active ? 'ok' : barkState.cls" @click="openChannel('bark')">
            <i class="dot" />Bark · {{ barkState.text }}
          </button>
          <button type="button" class="ticker-chip" :class="webhookState.active ? 'ok' : webhookState.cls" @click="openChannel('webhook')">
            <i class="dot" />Webhook · {{ webhookState.text }}
          </button>
          <button type="button" class="ticker-chip" :class="emailState.active ? 'ok' : emailState.cls" @click="openChannel('email')">
            <i class="dot" />邮件 · {{ emailState.text }}
          </button>
        </div>
        <button type="button" class="btn small primary ticker-cta" :disabled="busy.all" @click="testAll">
          {{ busy.all ? '发送中…' : '给启用渠道发测试' }}
        </button>
      </section>

      <p v-if="notes.all" class="status-banner" :class="notes.all.ok ? 'ok' : 'bad'" role="status">{{ notes.all.text }}</p>

      <!-- 移动端分段切换（≤ 640px，对应 mob-a-cinema） -->
      <div v-if="isMobile" class="mob-seg" role="tablist" aria-label="推送设置分区">
        <button type="button" class="pill" :class="{ on: mobTab === 'channels' }" :aria-selected="mobTab === 'channels'" @click="mobTab = 'channels'">
          渠道 <span class="mono">{{ inUseCount }}/6</span>
        </button>
        <button type="button" class="pill" :class="{ on: mobTab === 'rules' }" :aria-selected="mobTab === 'rules'" @click="mobTab = 'rules'">
          规则
        </button>
        <button type="button" class="pill" :class="{ on: mobTab === 'log' }" :aria-selected="mobTab === 'log'" @click="mobTab = 'log'">
          记录 <span class="mono">{{ recent?.length ?? 0 }}</span>
        </button>
      </div>

      <!-- 区段 1：推送渠道（桌面 2×3 影院卡片网格 / 移动单列紧凑横卡） -->
      <section v-show="!isMobile || mobTab === 'channels'" class="sec" aria-labelledby="h-ch">
        <div class="sec-head">
          <div class="sec-title">
            <h2 id="h-ch">推送渠道</h2>
            <span class="sec-sub">同一条提醒会同时发往所有启用渠道，站内信始终在顶栏铃铛保留一份</span>
          </div>
          <span v-if="!setup.publicUrl" class="warn-inline">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <circle cx="12" cy="12" r="10" />
              <path d="M12 8v4m0 4h.01" />
            </svg>
            未设 <code>PUBLIC_URL</code>：外部渠道消息不带链接
          </span>
        </div>

        <div class="ch-grid">
          <!-- 1. 站内信 -->
          <article class="ch-card active">
            <div class="ch-top">
              <span class="ch-ico accent" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
                  <path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" />
                  <path d="M10 20a2 2 0 0 0 4 0" />
                </svg>
              </span>
              <div class="ch-head-info">
                <div class="ch-title-row">
                  <b>站内信</b>
                  <span class="state-pill ok">始终开启</span>
                </div>
              </div>
            </div>
            <p class="ch-desc">所有提醒都会汇聚到全局顶栏通知铃铛，显示未读红点，点击直达对应影片。</p>
            <div class="ch-foot">
              <span class="ch-meta">{{ notes.inbox ? notes.inbox.text : '全局顶栏铃铛实时汇总' }}</span>
              <div class="ch-ops">
                <button type="button" class="btn small ghost" :disabled="busy.inbox" @click="testInbox">发测试</button>
              </div>
            </div>
          </article>

          <!-- 2. 浏览器推送 -->
          <article class="ch-card" :class="{ active: webpushState.active }">
            <div class="ch-top">
              <span class="ch-ico" :class="{ ok: webpushState.active }" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
                  <rect x="2" y="3" width="20" height="14" rx="2" />
                  <path d="M8 21h8M12 17v4" />
                </svg>
              </span>
              <div class="ch-head-info">
                <div class="ch-title-row">
                  <b>浏览器推送</b>
                  <span class="state-pill" :class="webpushState.cls">{{ webpushState.text }}</span>
                </div>
              </div>
            </div>
            <p class="ch-desc">
              电脑和安卓浏览器直开可用；iPhone 先添加到主屏幕。<template v-if="!canPush">当前连接不支持（需 HTTPS）。</template>
            </p>
            <div class="ch-foot">
              <span class="ch-meta">{{ firstChannelFoot('webpush', canPush ? '支持多设备独立开关' : '需要 HTTPS 或 localhost') }}</span>
              <div class="ch-ops">
                <button v-if="canPush && !thisEndpoint" type="button" class="btn small primary" :disabled="busy.webpush" @click="enablePush">
                  开启本机
                </button>
                <button v-else-if="canShowIosInstall" type="button" class="btn small primary" @click="openInstallGuide(true)">
                  添加到主屏幕
                </button>
                <button type="button" class="btn small" @click="openChannel('webpush')">{{ byKind('webpush').length ? '管理设备' : '详情' }}</button>
              </div>
            </div>
          </article>

          <!-- 3. Telegram -->
          <article class="ch-card" :class="{ active: tgState.active }">
            <div class="ch-top">
              <span class="ch-ico blue" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                  <path d="m22 2-7 20-4-9-9-4Z" />
                  <path d="M22 2 11 13" />
                </svg>
              </span>
              <div class="ch-head-info">
                <div class="ch-title-row">
                  <b>Telegram</b>
                  <span class="state-pill" :class="tgState.cls">{{ tgState.text }}</span>
                </div>
              </div>
            </div>
            <p class="ch-desc">
              <template v-if="setup.telegram.configured">通过站长配置的 @{{ setup.telegram.botUsername }} 推送，支持多账号两步绑定。</template>
              <template v-else-if="isAdmin">填一次 @BotFather Token 全站共用，个人扫码或点链接即可绑定。</template>
              <template v-else>站长配置好 Telegram Bot 之后，可在此两步完成个人绑定。</template>
            </p>
            <div class="ch-foot">
              <span class="ch-meta">{{ firstChannelFoot('telegram', setup.telegram.configured ? `@${setup.telegram.botUsername}` : isAdmin ? '站长可一键接入' : '等待站长配置') }}</span>
              <div class="ch-ops">
                <button
                  type="button"
                  class="btn small"
                  :class="{ primary: setup.telegram.configured && !byKind('telegram').length }"
                  @click="openChannel('telegram')"
                >
                  {{ byKind('telegram').length ? '管理绑定' : setup.telegram.configured ? '绑定账号' : isAdmin ? '配置 Bot' : '查看' }}
                </button>
              </div>
            </div>
          </article>

          <!-- 4. Bark -->
          <article class="ch-card" :class="{ active: barkState.active }">
            <div class="ch-top">
              <span class="ch-ico" :class="{ ok: barkState.active }" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
                  <rect x="5" y="2" width="14" height="20" rx="2.5" />
                  <path d="M12 18h.01" />
                </svg>
              </span>
              <div class="ch-head-info">
                <div class="ch-title-row">
                  <b>Bark</b>
                  <span class="state-pill" :class="barkState.cls">{{ barkState.text }}</span>
                </div>
              </div>
            </div>
            <p class="ch-desc">面向 iPhone / iPad 的原生 APNs 推送，复制 Bark App 中的专属地址即可添加。</p>
            <div class="ch-foot">
              <span class="ch-meta">{{ firstChannelFoot('bark', '支持多台苹果设备') }}</span>
              <div class="ch-ops">
                <button type="button" class="btn small" @click="openChannel('bark')">{{ byKind('bark').length ? '管理地址' : '+ 添加地址' }}</button>
              </div>
            </div>
          </article>

          <!-- 5. Webhook -->
          <article class="ch-card" :class="{ active: webhookState.active }">
            <div class="ch-top">
              <span class="ch-ico" :class="{ ok: webhookState.active }" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
                  <polyline points="16 18 22 12 16 6" />
                  <polyline points="8 6 2 12 8 18" />
                </svg>
              </span>
              <div class="ch-head-info">
                <div class="ch-title-row">
                  <b>Webhook</b>
                  <span class="state-pill" :class="webhookState.cls">{{ webhookState.text }}</span>
                </div>
              </div>
            </div>
            <p class="ch-desc">兼容企微 / 钉钉 / 飞书机器人、Server酱与 PushPlus，支持 GET 占位符或 POST JSON。</p>
            <div class="ch-foot">
              <span class="ch-meta">{{ firstChannelFoot('webhook', '支持 {title} {body} {url}') }}</span>
              <div class="ch-ops">
                <button type="button" class="btn small" @click="openChannel('webhook')">{{ byKind('webhook').length ? '管理地址' : '+ 添加地址' }}</button>
              </div>
            </div>
          </article>

          <!-- 6. 邮件 -->
          <article class="ch-card" :class="{ active: emailState.active, dim: !setup.email.configured && !byKind('email').length }">
            <div class="ch-top">
              <span class="ch-ico" :class="{ ok: emailState.active }" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round">
                  <rect x="2" y="4" width="20" height="16" rx="2" />
                  <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                </svg>
              </span>
              <div class="ch-head-info">
                <div class="ch-title-row">
                  <b>邮件</b>
                  <span class="state-pill" :class="emailState.cls">{{ emailState.text }}</span>
                </div>
              </div>
            </div>
            <p class="ch-desc">
              <template v-if="setup.email.configured">每日汇总最多一封；验证过的邮箱也能用来找回密码。</template>
              <template v-else-if="isAdmin">在后台 <RouterLink to="/admin/system" class="link">系统与备份</RouterLink> 配置 SMTP 后可添加邮箱。</template>
              <template v-else>站长配置好邮件服务（SMTP）后即可添加邮箱并用于找回密码。</template>
            </p>
            <div class="ch-foot">
              <span class="ch-meta">{{ firstChannelFoot('email', '最多支持 3 个邮箱') }}</span>
              <div class="ch-ops">
                <RouterLink v-if="!setup.email.configured && isAdmin && !byKind('email').length" to="/admin/system" class="btn small ghost">去配置 →</RouterLink>
                <button v-else type="button" class="btn small" @click="openChannel('email')">{{ byKind('email').length ? '管理邮箱' : '+ 添加邮箱' }}</button>
              </div>
            </div>
          </article>
        </div>
      </section>

      <!-- 区段 2：推送规则与实时预览（桌面 1.55fr : 1fr 同高并排 / 移动按 rules 与 log 分段） -->
      <PushRulesSection
        :prefs="prefs"
        :saved-mode="setup.prefs.mode"
        :timezone="setup.timezone"
        :now-min="nowMin"
        :recent="recent"
        :is-admin="isAdmin"
        :is-mobile="isMobile"
        :mob-tab="mobTab"
      />

      <!-- 统一渠道配置弹窗（桌面居中 / 移动半屏抽屉） -->
      <ChannelConfigSheet
        :kind="activeChannel"
        :setup="setup"
        :is-admin="isAdmin"
        :can-push="canPush"
        :this-endpoint="thisEndpoint"
        :tg-bind="tgBind"
        :busy="busy"
        :notes="notes"
        @close="activeChannel = null"
        @enable-push="enablePush"
        @disable-push="disablePush"
        @save-telegram-token="saveToken"
        @start-telegram-bind="startBind"
        @finish-telegram-bind="finishBind"
        @add-url="addUrl"
        @add-email="addEmail"
        @verify-email="verifyEmail"
        @resend-email="resendEmail"
        @test-channel="testChannel"
        @toggle-channel="toggleChannel"
        @remove-channel="removeChannel"
      />
    </template>

    <!-- 底部保存栏 -->
    <div v-if="setup && (dirty || saved || error)" class="save-bar" role="region" aria-label="保存推送规则">
      <span v-if="error" class="bar-msg bad" role="alert">{{ error }}</span>
      <span v-else-if="dirty" class="bar-msg warn"><i aria-hidden="true" />{{ changes.join('、') }}有改动，还没保存</span>
      <span v-else class="bar-msg ok" role="status">推送规则已保存</span>
      <span class="grow" />
      <template v-if="dirty">
        <button type="button" class="btn ghost" @click="reset">撤销改动</button>
        <button type="button" class="btn primary" :disabled="saving" @click="save">{{ saving ? '保存中…' : '保存设置' }}</button>
      </template>
    </div>
  </div>
</template>

<style scoped>
/* 与 FollowingView.vue 一致的页头与节奏 */
.head { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 22px; }
h1 { margin: 0; font-size: 30px; }
.title { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; }
.summary { font-size: 14px; color: var(--text-3); }
.summary b { color: var(--accent-text); font-weight: 600; }
.xs { font-size: 12px; }
.grow { flex: 1; }
code { font-family: var(--mono); font-size: 12px; padding: 1px 5px; border-radius: 5px; background: var(--surface-2); border: 1px solid var(--line-soft); color: var(--text-2); }

/* 单行通道状态条（与追剧页 .ticker 同构） */
.ticker {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  margin-bottom: 18px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--rim);
}
.ticker-label {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-2);
  padding-right: 10px;
  border-right: 1px solid var(--line);
}
.ticker-label svg { color: var(--accent-text); }
.ticker-chips {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding-right: 18px;
  overflow-x: auto;
  scrollbar-width: none;
  mask-image: linear-gradient(90deg, #000 0, #000 calc(100% - 20px), transparent 100%);
  -webkit-mask-image: linear-gradient(90deg, #000 0, #000 calc(100% - 20px), transparent 100%);
}
.ticker-chip {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 29px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--surface-2);
  border: 1px solid var(--line-soft);
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
  transition: border-color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.ticker-chip:hover { border-color: var(--line-strong); color: var(--text); }
.ticker-chip.ok { background: var(--ok-soft); border-color: rgb(71 201 134 / 0.3); color: var(--ok-text); }
.ticker-chip.hot { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent-text); font-weight: 600; }
.ticker-chip.warn { background: var(--warn-soft); border-color: rgb(234 185 73 / 0.3); color: var(--warn); }
.dot { width: 6px; height: 6px; border-radius: 999px; background: currentColor; flex: none; }
.ticker-cta { flex: none; }

.status-banner {
  margin: -6px 0 16px;
  padding: 9px 13px;
  border-radius: var(--r-sm);
  font-size: 13px;
}
.status-banner.ok { background: var(--ok-soft); border: 1px solid rgb(71 201 134 / 0.28); color: var(--ok-text); }
.status-banner.bad { background: var(--bad-soft); border: 1px solid rgb(240 110 110 / 0.34); color: var(--bad-text); }

/* 移动端胶囊分段 */
.mob-seg { display: flex; gap: 6px; margin-bottom: 14px; }
.pill {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 36px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--line-soft);
  background: var(--surface);
  color: var(--text-2);
  font-size: 13px;
  cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.pill.on { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent-text); font-weight: 600; }
.pill .mono { font-size: 11.5px; opacity: 0.85; }

/* 区段头 */
.sec { margin-bottom: 26px; }
.sec-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 13px;
}
.sec-title { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.sec-title h2 { margin: 0; font-size: 17px; font-weight: 600; }
.sec-sub { font-size: 12.5px; color: var(--text-3); }
.warn-inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--warn);
}

/* 状态胶囊（与 FollowingView.vue 一致） */
.state-pill {
  display: inline-flex;
  align-items: center;
  height: 21px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}
.state-pill.ok { background: var(--ok-soft); border: 1px solid rgb(71 201 134 / 0.3); color: var(--ok-text); }
.state-pill.accent { background: var(--accent-soft); border: 1px solid var(--accent-border); color: var(--accent-text); }
.state-pill.warn { background: var(--warn-soft); border: 1px solid rgb(234 185 73 / 0.3); color: var(--warn); }
.state-pill.muted { background: var(--surface-2); border: 1px solid var(--line); color: var(--text-3); }
.state-pill.admin { background: var(--ad-soft); border: 1px solid rgb(130 159 255 / 0.34); color: var(--ad-text); }

/* 渠道 3×2 影院网格 */
.ch-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.ch-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 15px 16px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line-soft);
  box-shadow: var(--rim);
  transition: border-color var(--t-fast) var(--ease);
}
.ch-card:hover { border-color: var(--line-strong); }
.ch-card.active {
  border-color: var(--accent-border);
  background: linear-gradient(135deg, rgb(var(--accent-rgb) / 0.075), var(--surface) 54%);
}
.ch-card.dim { opacity: 0.72; }
.ch-top { display: flex; align-items: center; gap: 11px; }
.ch-ico {
  width: 38px;
  height: 38px;
  flex: none;
  border-radius: var(--radius);
  background: var(--surface-2);
  border: 1px solid var(--line-soft);
  color: var(--text-2);
  display: grid;
  place-items: center;
}
.ch-ico.accent { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent-text); }
.ch-ico.ok { background: var(--ok-soft); border-color: rgb(71 201 134 / 0.3); color: var(--ok-text); }
.ch-ico.blue { background: var(--ad-soft); border-color: rgb(130 159 255 / 0.34); color: var(--ad-text); }
.ch-head-info { flex: 1; min-width: 0; }
.ch-title-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ch-title-row b { font-size: 15px; font-weight: 700; }
.ch-desc {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-3);
  line-height: 1.5;
  min-height: 37px;
}
.ch-foot {
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px solid var(--line-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ch-meta { font-size: 12px; color: var(--text-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.ch-ops { display: flex; align-items: center; gap: 6px; flex: none; }

/* 底部保存栏 */
.has-bar { padding-bottom: 110px; }
.save-bar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 25;
  padding: 13px max(28px, calc((100vw - 1340px) / 2 + 28px));
  background: rgb(16 18 22 / 0.94);
  border-top: 1px solid var(--accent-border);
  backdrop-filter: blur(14px);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  box-shadow: 0 -8px 28px rgb(0 0 0 / 0.45);
}
.bar-msg { display: inline-flex; align-items: center; gap: 8px; font-size: 13.5px; }
.bar-msg i { width: 8px; height: 8px; border-radius: 999px; background: currentColor; }
.bar-msg.ok { color: var(--ok-text); }
.bar-msg.warn { color: var(--warn); }
.bar-msg.bad { color: var(--bad-text); }

@media (max-width: 1080px) {
  .ch-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 640px) {
  h1 { font-size: 24px; }
  .head { margin-bottom: 14px; gap: 10px; }
  .ticker { padding: 8px 10px; margin-bottom: 12px; gap: 8px; }
  .ticker-label { display: none; }
  .ch-grid { grid-template-columns: minmax(0, 1fr); gap: 9px; }
  .ch-card { padding: 13px 14px; }
  .ch-desc { min-height: 0; }
  .save-bar { padding: 12px 14px; }
  .save-bar .bar-msg { flex-basis: 100%; }
}
</style>
