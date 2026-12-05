<script setup lang="ts">
import type { NotificationItem, NotifyPrefs, PushChannelInfo, PushChannelKind, PushSetup } from '@vodhub/shared';
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { onBeforeRouteLeave } from 'vue-router';
import { api } from '../api.ts';
import MyTabs from '../components/MyTabs.vue';
import ChannelConfigSheet, { type NoteState } from '../components/settings/ChannelConfigSheet.vue';
import {
  buildPreviewCopy,
  buildSummaryParts,
  CHANNEL_NAME,
  channelItemState,
  computeQuietTimeline,
  DAY_MINUTES,
  diffPrefs,
  formatMinutes,
  formatViaTags,
  pctOfDay,
  PUSH_RULES,
} from '../lib/pushSettings.ts';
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
const isMobile = ref(false);

function updateViewport() {
  isMobile.value = window.matchMedia('(max-width: 640px)').matches;
}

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
  updateViewport();
  window.addEventListener('resize', updateViewport);
  window.addEventListener('beforeunload', beforeUnload);
  void load();
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', updateViewport);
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
  () => setup.value?.channels.filter((c) => c.enabled && c.verified && (c.kind !== 'email' || setup.value?.email.configured)) ?? [],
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
    return usable.value.length ? `已发到站内信和 ${usable.value.length} 个启用渠道` : '已发到站内信（暂未启用其他渠道）';
  });

const toggleChannel = (c: PushChannelInfo) => act(`ch${c.id}`, async () => void (await api.push.updateChannel(c.id, { enabled: !c.enabled })));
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

const resendEmail = (c: PushChannelInfo) => act(`ch${c.id}`, async () => (await api.push.resendEmail(c.id), '已重新发送验证码'));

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

const rules = computed(() => PUSH_RULES.filter((r) => !r.admin || isAdmin.value));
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

const quiet = computed(() => (prefs.value ? computeQuietTimeline(prefs.value.quietStart, prefs.value.quietEnd, nowMin.value) : null));
const nowText = computed(() => formatMinutes(nowMin.value));

/** 从最近通知中提取一部真实片名用于预览，没记录时回退默认 */
const sampleShow = computed(() => {
  const first = recent.value?.find((n) => /《([^》]+)》/.test(n.title));
  return first?.title.match(/《([^》]+)》/)?.[1] ?? null;
});

const preview = computed(() => (prefs.value ? buildPreviewCopy(prefs.value, sampleShow.value) : null));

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

const via = (n: NotificationItem) => formatViaTags(n, setup.value?.prefs.mode ?? 'realtime');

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
      <section v-show="!isMobile || mobTab === 'rules' || mobTab === 'log'" class="sec" aria-labelledby="h-rules">
        <div v-if="!isMobile" class="sec-head">
          <div class="sec-title">
            <h2 id="h-rules">推送规则与实时预览</h2>
            <span class="sec-sub">修改规则后底部弹出保存栏；右侧实时演示当前规则下的提醒样式与最近送达记录</span>
          </div>
        </div>

        <div class="rules-deck">
          <!-- 左：规则面板 -->
          <div v-show="!isMobile || mobTab === 'rules'" class="panel">
            <div class="panel-pad">
              <!-- 推送方式 -->
              <fieldset class="mode-grid">
                <legend class="sr-only">推送方式</legend>
                <label class="mode-card" :class="{ on: prefs.mode === 'realtime' }">
                  <input v-model="prefs.mode" type="radio" name="mode" value="realtime" class="sr-only" />
                  <span class="mode-head"><b>实时推送</b><span class="radio-dot" aria-hidden="true" /></span>
                  <span class="mode-sub">确认新集能播放后马上推送；10 分钟内多个片源的同一次更新只推一次。</span>
                </label>

                <label class="mode-card" :class="{ on: prefs.mode === 'digest' }">
                  <input v-model="prefs.mode" type="radio" name="mode" value="digest" class="sr-only" />
                  <span class="mode-head"><b>每日汇总</b><span class="radio-dot" aria-hidden="true" /></span>
                  <span class="mode-sub">每天固定时间合并推一条，列出这段时间的全部更新；线路异常仍实时提醒。</span>
                  <span v-if="prefs.mode === 'digest'" class="digest-row" @click.stop>
                    <span>每天</span>
                    <input id="digest-time" v-model="prefs.digestTime" type="time" class="time-in" aria-label="每日汇总的推送时间" required />
                    <span>推送</span>
                  </span>
                </label>
              </fieldset>

              <!-- 免打扰时段与 24h 胶片时间轴 -->
              <div class="quiet-box">
                <div class="quiet-top">
                  <div class="quiet-text">
                    <b>免打扰时段</b>
                    <p>
                      这段时间的提醒先暂存，结束后合并成一条推送（站内信照常）。按 <code class="mono">{{ setup.timezone }}</code> 计算，可在
                      <RouterLink to="/account" class="link">账号</RouterLink> 修改。
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    class="switch"
                    :aria-checked="prefs.quietEnabled"
                    aria-label="免打扰时段"
                    @click="prefs.quietEnabled = !prefs.quietEnabled"
                  >
                    <span />
                  </button>
                </div>

                <template v-if="prefs.quietEnabled && quiet">
                  <div class="quiet-times">
                    <label for="qs">从</label>
                    <input id="qs" v-model="prefs.quietStart" type="time" class="time-in" required />
                    <label for="qe">{{ quiet.crosses ? '到第二天' : '到' }}</label>
                    <input id="qe" v-model="prefs.quietEnd" type="time" class="time-in" required />
                    <span class="mono faint">{{ quiet.lenText }}</span>
                  </div>
                  <div
                    class="timeline"
                    role="img"
                    :aria-label="`一天 24 小时里，${prefs.quietStart} 到${quiet.crosses ? '第二天 ' : ' '}${prefs.quietEnd} 免打扰，现在 ${nowText} ${quiet.inQuiet ? '处在免打扰时段' : '会正常推送'}`"
                  >
                    <div class="track">
                      <span
                        v-for="(b, idx) in quiet.bands"
                        :key="idx"
                        class="band"
                        :style="{ left: pctOfDay(b.from), width: pctOfDay(b.to - b.from) }"
                      />
                      <span v-if="quiet.quietLabel !== null" class="tl-label q" :style="{ left: pctOfDay(quiet.quietLabel) }">免打扰</span>
                      <span v-if="quiet.normalLabel !== null" class="tl-label n" :style="{ left: pctOfDay(quiet.normalLabel) }">正常推送</span>
                      <span class="now-line" :style="{ left: pctOfDay(nowMin) }" />
                    </div>
                    <div class="ticks mono" aria-hidden="true">
                      <span style="left: 0" :class="{ hide: nowMin < 110 }">0:00</span>
                      <span
                        v-for="h in [6, 12, 18]"
                        :key="h"
                        class="mid"
                        :style="{ left: pctOfDay(h * 60) }"
                        :class="{ hide: Math.abs(nowMin - h * 60) < 100 }"
                      >
                        {{ h }}:00
                      </span>
                      <span class="mid now-t" :style="{ left: pctOfDay(nowMin) }">现在 {{ nowText }}</span>
                      <span style="right: 0" :class="{ hide: nowMin > DAY_MINUTES - 150 }">24:00</span>
                    </div>
                  </div>
                </template>
              </div>

              <!-- 提醒事件开关（2×2 紧凑格） -->
              <ul class="rule-grid">
                <li v-for="r in rules" :key="r.key" class="rule-tile">
                  <div class="rule-tile-info">
                    <span class="rule-tile-name">
                      <b>{{ r.label }}</b>
                      <span v-if="r.admin" class="state-pill admin">管理员</span>
                    </span>
                    <span class="rule-tile-hint">{{ r.hint }}</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    class="switch"
                    :aria-checked="prefs[r.key]"
                    :aria-label="r.label"
                    @click="prefs[r.key] = !prefs[r.key]"
                  >
                    <span />
                  </button>
                </li>
              </ul>
            </div>
          </div>

          <!-- 右：联动提醒预览 + 最近推送记录合卡 -->
          <aside v-show="!isMobile || mobTab === 'log'" class="panel side-split">
            <div v-if="preview && (!isMobile || mobTab === 'log')" class="side-top">
              <div class="side-head">
                <h3>收到的提醒预览</h3>
                <span class="state-pill accent">{{ preview.badge }}</span>
              </div>
              <div class="toast-preview">
                <span class="toast-ico" aria-hidden="true">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z" /></svg>
                </span>
                <span class="toast-body">
                  <span class="toast-meta"><span>VodHub</span><span>刚刚</span></span>
                  <b>{{ preview.title }}</b>
                  <span>{{ preview.body }}</span>
                </span>
              </div>
              <span class="preview-cap">{{ preview.caption }}</span>
            </div>

            <div class="side-log">
              <div class="side-head">
                <h3>最近推送记录</h3>
                <span class="mono faint xs">近 {{ recent?.length ?? 0 }} 条</span>
              </div>
              <p v-if="!recent" class="faint xs">加载中…</p>
              <p v-else-if="!recent.length" class="faint xs">还没有推送记录，点上方按钮可发一条测试消息。</p>
              <ul v-else class="log-list">
                <li v-for="n in recent" :key="n.id" class="log-row">
                  <component :is="n.href ? 'RouterLink' : 'span'" :to="n.href ?? undefined" class="log-title">{{ n.title }}</component>
                  <span class="log-meta">
                    <span class="mono faint">{{ ago(n.createdAt) }}</span>
                    <span v-for="v in via(n)" :key="v.text" class="via-tag" :class="v.cls">{{ v.text }}</span>
                  </span>
                </li>
              </ul>
            </div>
          </aside>
        </div>
      </section>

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
.summary b { color: var(--accent); font-weight: 600; }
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
.ticker-label svg { color: var(--accent); }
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
.ticker-chip.ok { background: var(--ok-soft); border-color: rgb(77 199 141 / 0.3); color: var(--ok-text); }
.ticker-chip.hot { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent); font-weight: 600; }
.ticker-chip.warn { background: var(--warn-soft); border-color: rgb(242 207 91 / 0.3); color: var(--warn); }
.dot { width: 6px; height: 6px; border-radius: 999px; background: currentColor; flex: none; }
.ticker-cta { flex: none; }

.status-banner {
  margin: -6px 0 16px;
  padding: 9px 13px;
  border-radius: var(--r-sm);
  font-size: 13px;
}
.status-banner.ok { background: var(--ok-soft); border: 1px solid rgb(77 199 141 / 0.28); color: var(--ok-text); }
.status-banner.bad { background: var(--bad-soft); border: 1px solid rgb(234 111 94 / 0.34); color: var(--bad-text); }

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
.pill.on { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent); font-weight: 600; }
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
.state-pill.ok { background: var(--ok-soft); border: 1px solid rgb(77 199 141 / 0.3); color: var(--ok-text); }
.state-pill.accent { background: var(--accent-soft); border: 1px solid var(--accent-border); color: var(--accent); }
.state-pill.warn { background: var(--warn-soft); border: 1px solid rgb(242 207 91 / 0.3); color: var(--warn); }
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
  background: linear-gradient(135deg, rgb(242 166 59 / 0.075), var(--surface) 54%);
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
.ch-ico.accent { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent); }
.ch-ico.ok { background: var(--ok-soft); border-color: rgb(77 199 141 / 0.3); color: var(--ok-text); }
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

/* 规则 + 联动预览/记录同高双栏 */
.rules-deck {
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) minmax(320px, 1fr);
  gap: 14px;
  align-items: stretch;
}
.panel {
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--rim);
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.panel-pad { padding: 18px; display: grid; gap: 14px; }

/* 推送方式 */
.mode-grid { margin: 0; padding: 0; border: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.mode-card {
  padding: 13px 15px;
  border-radius: var(--radius);
  border: 1px solid var(--line);
  background: var(--surface-0);
  display: grid;
  gap: 5px;
  align-content: start;
  cursor: pointer;
  transition: border-color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease);
}
.mode-card:hover { border-color: var(--line-strong); }
.mode-card.on { border-color: var(--accent); background: rgb(242 166 59 / 0.08); }
.mode-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.mode-head b { font-size: 14.5px; font-weight: 600; }
.radio-dot {
  width: 16px;
  height: 16px;
  border-radius: 999px;
  border: 1.5px solid var(--line-strong);
  display: grid;
  place-items: center;
  flex: none;
}
.mode-card.on .radio-dot { border-color: var(--accent); }
.mode-card.on .radio-dot::after { content: ''; width: 8px; height: 8px; border-radius: 999px; background: var(--accent); }
.mode-sub { font-size: 12.5px; color: var(--text-3); line-height: 1.48; }
.digest-row { display: flex; align-items: center; gap: 8px; margin-top: 4px; font-size: 12.5px; color: var(--text-2); cursor: default; }

.time-in {
  height: 34px;
  padding: 0 9px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line);
  background: var(--bg);
  color: var(--text);
  font-family: var(--mono);
  font-size: 13px;
  color-scheme: dark;
  transition: border-color var(--t-fast) var(--ease), box-shadow var(--t-fast) var(--ease);
}
.time-in:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgb(242 166 59 / 0.14); outline: none; }

/* 免打扰盒与 24h 时间轴 */
.quiet-box {
  padding: 14px 15px;
  border-radius: var(--radius);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
  display: grid;
  gap: 12px;
}
.quiet-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; }
.quiet-text { min-width: 0; }
.quiet-text b { font-size: 14.5px; font-weight: 600; }
.quiet-text p { margin: 3px 0 0; font-size: 12.5px; color: var(--text-3); line-height: 1.5; }
.quiet-times { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 13px; color: var(--text-2); }

.timeline { display: grid; gap: 6px; }
.track {
  position: relative;
  height: 28px;
  border-radius: var(--r-sm);
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  overflow: hidden;
}
.band {
  position: absolute;
  top: 0;
  bottom: 0;
  background: repeating-linear-gradient(135deg, #2d2925 0 6px, #211e1b 6px 12px);
}
.tl-label {
  position: absolute;
  top: 0;
  bottom: 0;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  font-size: 11.5px;
  white-space: nowrap;
  pointer-events: none;
}
.tl-label.q { color: var(--text-2); }
.tl-label.n { color: var(--accent); font-weight: 600; }
.now-line { position: absolute; top: 0; bottom: 0; width: 2px; margin-left: -1px; background: var(--text); }
.ticks { position: relative; height: 16px; font-size: 11px; color: var(--text-3); }
.ticks span { position: absolute; white-space: nowrap; }
.ticks .mid { transform: translateX(-50%); }
.ticks .now-t { color: var(--text); }
.ticks .hide { visibility: hidden; }

/* 4 项事件开关（2×2 紧凑格） */
.rule-grid {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.rule-tile {
  padding: 12px 13px;
  border-radius: var(--radius);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.rule-tile-info { min-width: 0; display: grid; gap: 3px; }
.rule-tile-name { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.rule-tile-name b { font-size: 13.5px; font-weight: 600; }
.rule-tile-hint { font-size: 12px; color: var(--text-3); line-height: 1.4; }

.switch {
  flex: none;
  position: relative;
  width: 44px;
  height: 26px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid var(--line-soft);
  background: var(--surface-3);
  cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease);
}
.switch::before { content: ''; position: absolute; inset: -7px; }
.switch span {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 20px;
  height: 20px;
  border-radius: 999px;
  background: var(--text-2);
  transition: transform 190ms var(--ease), background-color var(--t-fast) var(--ease);
}
.switch[aria-checked='true'] { background: var(--accent); border-color: transparent; }
.switch[aria-checked='true'] span { transform: translateX(18px); background: var(--accent-ink); }

/* 右侧联动预览 + 最近推送合卡 */
.side-split { display: flex; flex-direction: column; }
.side-top {
  padding: 18px;
  display: grid;
  gap: 11px;
  border-bottom: 1px solid var(--line-soft);
}
.side-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.side-head h3 { margin: 0; font-size: 14.5px; font-weight: 600; }
.toast-preview {
  padding: 12px 13px;
  border-radius: var(--r-md);
  background: var(--surface-2);
  border: 1px solid var(--line);
  box-shadow: var(--shadow-sm), var(--rim);
  display: flex;
  gap: 11px;
  align-items: flex-start;
}
.toast-ico {
  width: 34px;
  height: 34px;
  flex: none;
  border-radius: 9px;
  background: var(--accent);
  color: var(--accent-ink);
  display: grid;
  place-items: center;
}
.toast-body { flex: 1; min-width: 0; display: grid; gap: 2px; font-size: 12.5px; color: var(--text-2); }
.toast-body b { font-size: 13.5px; color: var(--text); font-weight: 600; }
.toast-meta { display: flex; justify-content: space-between; font-size: 11.5px; color: var(--text-3); }
.preview-cap { font-size: 12px; color: var(--text-3); line-height: 1.5; }

.side-log { padding: 16px 18px 18px; display: flex; flex-direction: column; gap: 10px; flex: 1; }
.log-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.log-row {
  padding: 9px 11px;
  border-radius: var(--r-sm);
  background: var(--surface-0);
  border: 1px solid var(--line-soft);
  display: grid;
  gap: 4px;
}
.log-title { font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.log-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 11.5px; }
.via-tag { padding: 1px 6px; border-radius: 4px; font-size: 11px; line-height: 17px; }
.via-tag.ok { background: var(--ok-soft); color: var(--ok-text); }
.via-tag.wait { background: var(--warn-soft); color: var(--warn); }
.via-tag.muted { background: var(--surface-2); color: var(--text-2); }

/* 底部保存栏 */
.has-bar { padding-bottom: 110px; }
.save-bar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 25;
  padding: 13px max(28px, calc((100vw - 1340px) / 2 + 28px));
  background: rgb(17 16 14 / 0.94);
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
  .rules-deck { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 640px) {
  h1 { font-size: 24px; }
  .head { margin-bottom: 14px; gap: 10px; }
  .ticker { padding: 8px 10px; margin-bottom: 12px; gap: 8px; }
  .ticker-label { display: none; }
  .ch-grid { grid-template-columns: minmax(0, 1fr); gap: 9px; }
  .ch-card { padding: 13px 14px; }
  .ch-desc { min-height: 0; }
  .panel-pad { padding: 14px; }
  .mode-grid,
  .rule-grid { grid-template-columns: minmax(0, 1fr); }
  .side-top,
  .side-log { padding: 14px; }
  .save-bar { padding: 12px 14px; }
  .save-bar .bar-msg { flex-basis: 100%; }
}
</style>
