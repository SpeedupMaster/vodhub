import type { PushChannelKind } from '@vodhub/shared';
import type { FetchLike } from '../collector/applecms.ts';
import { type LookupFn, readTextLimited, safeFetch } from '../net/safe-fetch.ts';
import { maskEmail, renderMail } from './mail.ts';

/** 一条要推出去的消息 */
export interface PushMessage {
  title: string;
  body: string;
  /** 绝对地址（设置了 PUBLIC_URL 才有） */
  url: string | null;
  /** 站内路径，浏览器推送点开时用 */
  path: string | null;
  /** 浏览器推送的分组标签：同一 tag 的通知会替换而不是堆叠 */
  tag?: string;
}

export interface WebPushConfig {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}
export interface TelegramConfig {
  chatId: string;
  chatName: string;
}
export interface UrlConfig {
  url: string;
}
export interface EmailConfig {
  address: string;
}
export type ChannelConfig = WebPushConfig | TelegramConfig | UrlConfig | EmailConfig;

export interface SendContext {
  fetch?: FetchLike;
  allowPrivateUrls?: boolean;
  lookup?: LookupFn;
  telegramToken: string | null;
  vapid: { publicKey: string; privateKey: string; subject: string } | null;
  /** 站长配置了 SMTP 时才有 */
  mail: ((to: string, subject: string, text: string, html: string) => Promise<void>) | null;
}

export class ChannelError extends Error {
  /** 订阅已失效（Web Push 404 / 410），应删除这个渠道 */
  constructor(
    message: string,
    readonly gone = false,
  ) {
    super(message);
  }
}

export const CHANNEL_LABEL: Record<PushChannelKind, string> = {
  webpush: '浏览器推送',
  telegram: 'Telegram',
  bark: 'Bark',
  webhook: 'Webhook',
  email: '邮件',
};

const TIMEOUT_MS = 10_000;

export const isHttpUrl = (u: string) => {
  try {
    const p = new URL(u);
    return p.protocol === 'http:' || p.protocol === 'https:';
  } catch {
    return false;
  }
};

/** 脱敏后的配置摘要 */
export function channelSummary(kind: PushChannelKind, config: ChannelConfig | null): string {
  if (!config) return '配置无法解密，请重新添加';
  if (kind === 'telegram') return (config as TelegramConfig).chatName;
  if (kind === 'email') return maskEmail((config as EmailConfig).address);
  if (kind === 'webpush') {
    const host = new URL((config as WebPushConfig).endpoint).host;
    if (host.includes('googleapis')) return 'Chrome / Edge（FCM）';
    if (host.includes('mozilla')) return 'Firefox';
    if (host.includes('apple')) return 'Safari';
    if (host.includes('windows') || host.includes('notify')) return 'Edge（WNS）';
    return host;
  }
  const u = new URL((config as UrlConfig).url);
  return `${u.host}/••••`;
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const MAX_WEBHOOK_RESP_BYTES = 64 * 1024;
const MAX_TELEGRAM_RESP_BYTES = 2 * 1024 * 1024;

/** 读响应，识别常见推送服务“HTTP 200 但业务失败”的返回 */
async function ensureOk(res: Response, what: string) {
  const text = await readTextLimited(res, MAX_WEBHOOK_RESP_BYTES).catch(() => '');
  if (!res.ok) throw new ChannelError(`${what} 返回 HTTP ${res.status}${text ? `：${text.slice(0, 120)}` : ''}`);
  if (!text) return;
  try {
    const j = JSON.parse(text) as {
      errcode?: number;
      errmsg?: string;
      code?: number;
      message?: string;
      msg?: string;
      ok?: boolean;
      description?: string;
    };
    if (typeof j.errcode === 'number' && j.errcode !== 0) throw new ChannelError(`${what}：${j.errmsg ?? j.errcode}`);
    if (typeof j.code === 'number' && j.code !== 0 && j.code !== 200)
      throw new ChannelError(`${what}：${j.message ?? j.msg ?? j.code}`);
    if (j.ok === false) throw new ChannelError(`${what}：${j.description ?? '失败'}`);
  } catch (err) {
    if (err instanceof ChannelError) throw err;
    // 不是 JSON：HTTP 2xx 就算成功
  }
}

async function call(ctx: SendContext, url: string, init: RequestInit, what: string) {
  let res: Response;
  try {
    res = await safeFetch(
      url,
      { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) },
      { fetch: ctx.fetch, allowPrivate: ctx.allowPrivateUrls, lookup: ctx.lookup, maxRedirects: 3 },
    );
  } catch (err) {
    throw new ChannelError(
      `${what} 请求失败：${err instanceof Error ? (err.name === 'TimeoutError' ? '超时' : err.message) : String(err)}`,
    );
  }
  return res;
}

export async function telegramApi<T>(ctx: SendContext, token: string, method: string, body: unknown): Promise<T> {
  const res = await call(
    ctx,
    `https://api.telegram.org/bot${token}/${method}`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
    'Telegram',
  );
  const raw = await readTextLimited(res, MAX_TELEGRAM_RESP_BYTES, 'Telegram 响应过大').catch(() => '');
  let j: { ok?: boolean; result?: T; description?: string } | null = null;
  if (raw) {
    try {
      j = JSON.parse(raw) as { ok?: boolean; result?: T; description?: string };
    } catch {
      j = null;
    }
  }
  if (!res.ok || !j?.ok) throw new ChannelError(`Telegram：${j?.description ?? `HTTP ${res.status}`}`);
  return j.result as T;
}

async function sendWebhook(ctx: SendContext, url: string, msg: PushMessage) {
  const text = msg.body ? `${msg.title}\n${msg.body}` : msg.title;
  const withLink = msg.url ? `${text}\n${msg.url}` : text;
  // 地址里有占位符：直接 GET（适合 PushPlus、自建服务等）
  if (/\{(title|body|url)\}/.test(url)) {
    const filled = url
      .replace(/\{title\}/g, encodeURIComponent(msg.title))
      .replace(/\{body\}/g, encodeURIComponent(msg.body))
      .replace(/\{url\}/g, encodeURIComponent(msg.url ?? ''));
    return ensureOk(await call(ctx, filled, { method: 'GET' }, 'Webhook'), 'Webhook');
  }
  const host = new URL(url).host;
  let payload: unknown;
  if (host === 'qyapi.weixin.qq.com') {
    payload = {
      msgtype: 'markdown',
      markdown: { content: `**${msg.title}**\n${msg.body}${msg.url ? `\n[打开](${msg.url})` : ''}` },
    };
  } else if (host.endsWith('dingtalk.com')) {
    payload = { msgtype: 'text', text: { content: withLink } };
  } else if (host.endsWith('feishu.cn') || host.endsWith('larksuite.com')) {
    payload = { msg_type: 'text', content: { text: withLink } };
  } else {
    // 通用：Server酱（title + desp）、PushPlus（title + content）等都能直接用
    payload = {
      title: msg.title,
      content: msg.body,
      desp: msg.url ? `${msg.body}\n\n${msg.url}` : msg.body,
      text: withLink,
      url: msg.url,
    };
  }
  const res = await call(
    ctx,
    url,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) },
    'Webhook',
  );
  return ensureOk(res, 'Webhook');
}

async function sendBark(ctx: SendContext, url: string, msg: PushMessage) {
  const body: Record<string, string> = { title: msg.title, body: msg.body || msg.title, group: 'VodHub' };
  if (msg.url) body.url = msg.url;
  const res = await call(
    ctx,
    url.replace(/\/+$/, ''),
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
    'Bark',
  );
  return ensureOk(res, 'Bark');
}

async function sendTelegram(ctx: SendContext, cfg: TelegramConfig, msg: PushMessage) {
  if (!ctx.telegramToken) throw new ChannelError('站长还没有配置 Telegram Bot');
  const text = `<b>${escapeHtml(msg.title)}</b>${msg.body ? `\n${escapeHtml(msg.body)}` : ''}`;
  await telegramApi(ctx, ctx.telegramToken, 'sendMessage', {
    chat_id: cfg.chatId,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    // 按钮只接受公网 http(s) 地址；没有 PUBLIC_URL 时不带按钮
    ...(msg.url && /^https?:\/\//.test(msg.url)
      ? { reply_markup: { inline_keyboard: [[{ text: '去看看', url: msg.url }]] } }
      : {}),
  });
}

async function sendWebPush(ctx: SendContext, cfg: WebPushConfig, msg: PushMessage) {
  if (!ctx.vapid) throw new ChannelError('VAPID 密钥未初始化');
  const webpush = await import('web-push');
  const payload = JSON.stringify({ title: msg.title, body: msg.body, path: msg.path ?? '/following', tag: msg.tag });
  let details: ReturnType<typeof webpush.generateRequestDetails>;
  try {
    details = webpush.generateRequestDetails(cfg, payload, { vapidDetails: ctx.vapid, TTL: 24 * 3600 });
  } catch (err) {
    throw new ChannelError(`浏览器推送订阅无效：${err instanceof Error ? err.message : String(err)}`, true);
  }
  const res = await call(
    ctx,
    details.endpoint,
    {
      method: details.method,
      headers: details.headers as Record<string, string>,
      body: details.body as unknown as Uint8Array,
    },
    '浏览器推送',
  );
  if (res.status === 404 || res.status === 410) throw new ChannelError('浏览器推送订阅已失效', true);
  if (!res.ok) throw new ChannelError(`浏览器推送服务返回 HTTP ${res.status}`);
}

async function sendEmail(ctx: SendContext, cfg: EmailConfig, msg: PushMessage) {
  if (!ctx.mail) throw new ChannelError('站长还没有配置邮件服务（SMTP）');
  const { text, html } = renderMail(msg);
  try {
    await ctx.mail(cfg.address, msg.title, text, html);
  } catch (err) {
    throw new ChannelError(`邮件发送失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function sendToChannel(ctx: SendContext, kind: PushChannelKind, config: ChannelConfig, msg: PushMessage) {
  switch (kind) {
    case 'webpush':
      return sendWebPush(ctx, config as WebPushConfig, msg);
    case 'telegram':
      return sendTelegram(ctx, config as TelegramConfig, msg);
    case 'bark':
      return sendBark(ctx, (config as UrlConfig).url, msg);
    case 'webhook':
      return sendWebhook(ctx, (config as UrlConfig).url, msg);
    case 'email':
      return sendEmail(ctx, config as EmailConfig, msg);
  }
}
