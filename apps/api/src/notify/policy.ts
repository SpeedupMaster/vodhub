import type { NotifyKind, NotifyPrefs } from '@vodhub/shared';
import { addDays, serverTimeZone, zonedDate, zonedMinutes, zonedTimeToUtc } from '@vodhub/shared';
import type { Logger } from '../collector/collector.ts';
import type { notifications } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import type { FetchLike, LookupFn } from '../net/safe-fetch.ts';
import type { MailTransportFactory } from './mail.ts';

export const DEFAULT_PREFS: NotifyPrefs = {
  mode: 'realtime',
  digestTime: '20:00',
  quietEnabled: false,
  quietStart: '23:00',
  quietEnd: '08:00',
  finishedAlert: true,
  onlineAlert: true,
  lineAlert: false,
  systemAlert: true,
};

/** 合并推送里最多列出几条 */
const MERGE_LINES = 6;

export class NotifyError extends AppError {}

const hm = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** 免打扰时段（按用户的时区，默认服务器时区），支持跨午夜，如 23:00–08:00 */
export function inQuietHours(
  prefs: Pick<NotifyPrefs, 'quietEnabled' | 'quietStart' | 'quietEnd'>,
  now: number,
  tz: string = serverTimeZone(),
): boolean {
  if (!prefs.quietEnabled) return false;
  const m = zonedMinutes(now, tz);
  const s = hm(prefs.quietStart);
  const e = hm(prefs.quietEnd);
  if (s === e) return false;
  return s < e ? m >= s && m < e : m >= s || m < e;
}

/** 最近一次（≤ now）的每日汇总时间点（按用户的时区） */
export function latestDigestDue(digestTime: string, now: number, tz: string = serverTimeZone()): number {
  const mins = hm(digestTime);
  const today = zonedDate(now, tz);
  const t = zonedTimeToUtc(today, mins, tz);
  return t <= now ? t : zonedTimeToUtc(addDays(today, -1), mins, tz);
}

/** 账号信息（时区、管理员），由 UsersService 提供 */
export interface UserDirectory {
  timezone(userKey: string): Promise<string>;
  adminKeys(): Promise<string[]>;
}

type NotificationRow = typeof notifications.$inferSelect;

/** 多条待推送的消息合成一条 */
export function mergeMessages(
  rows: Pick<NotificationRow, 'title'>[],
  digest: boolean,
): { title: string; body: string; path: string } {
  const lines = rows.slice(0, MERGE_LINES).map((r) => r.title);
  if (rows.length > MERGE_LINES) lines.push(`…还有 ${rows.length - MERGE_LINES} 条`);
  return {
    title: digest ? `追剧汇总 · ${rows.length} 条更新` : `VodHub · ${rows.length} 条新消息`,
    body: lines.join('\n'),
    path: '/following',
  };
}

export interface NotifyInput {
  userKey: string;
  kind: NotifyKind;
  title: string;
  body?: string;
  href?: string | null;
  videoId?: number | null;
}

export interface NotifyDeps {
  /** 加密渠道配置的密钥来源 */
  secretKey: string;
  /** 密钥轮换期兼容解密的旧密钥 */
  oldSecretKey?: string | null;
  publicUrl?: string | null;
  vapidSubject?: string | null;
  fetch?: FetchLike;
  /** 允许推送目标使用内网/保留地址（生产环境默认 false） */
  allowPrivateUrls?: boolean;
  /** 自定义 DNS 解析（测试用） */
  lookup?: LookupFn;
  now?: () => number;
  log?: Logger;
  users?: UserDirectory;
  /** 发邮件（测试注入），默认 nodemailer SMTP */
  mailTransport?: MailTransportFactory;
}
