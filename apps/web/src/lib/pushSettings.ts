import type { NotificationItem, NotifyPrefs, PushChannelInfo, PushChannelKind } from '@vodhub/shared';

export const DAY_MINUTES = 1440;

export const PUSH_RULES = [
  { key: 'finishedAlert', label: '完结提醒', hint: '追的剧完结时提醒：已完结，可以一口气看完了', admin: false },
  { key: 'onlineAlert', label: '预约上线提醒', hint: '预约的片名被收录时提醒，并自动加入追剧', admin: false },
  { key: 'lineAlert', label: '线路异常提醒', hint: '采集源熔断（连续失败被暂停）和恢复时提醒', admin: true },
  { key: 'systemAlert', label: '系统告警', hint: '采集、备份、TMDB 等后台任务失败和恢复时提醒', admin: true },
] as const;

export const CHANNEL_NAME: Record<PushChannelKind, string> = {
  webpush: '浏览器推送',
  telegram: 'Telegram',
  bark: 'Bark',
  webhook: 'Webhook',
  email: '邮件',
};

export interface QuietBand {
  from: number;
  to: number;
}

export interface QuietTimeline {
  bands: QuietBand[];
  crosses: boolean;
  lenText: string;
  inQuiet: boolean;
  quietLabel: number | null;
  normalLabel: number | null;
}

export function timeToMinutes(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

export function formatMinutes(min: number): string {
  const clamped = ((min % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function pctOfDay(min: number): string {
  return `${(min / DAY_MINUTES) * 100}%`;
}

/** 计算区间内标签中心点：若会被「现在」竖线遮挡，则挪到竖线较宽一侧，仍放不下则隐藏 */
function labelAt(seg: QuietBand, nowMin: number, minWidth: number): number | null {
  const mid = (seg.from + seg.to) / 2;
  if (Math.abs(nowMin - mid) >= 90 || nowMin <= seg.from || nowMin >= seg.to) {
    return seg.to - seg.from >= minWidth ? mid : null;
  }
  const left: QuietBand = { from: seg.from, to: nowMin - 30 };
  const right: QuietBand = { from: nowMin + 30, to: seg.to };
  const side = left.to - left.from >= right.to - right.from ? left : right;
  const center = (side.from + side.to) / 2;
  if (side.to - side.from < minWidth * 0.65 || Math.abs(center - nowMin) < 60) return null;
  return center;
}

export function computeQuietTimeline(start: string, end: string, nowMin: number): QuietTimeline {
  const s = timeToMinutes(start);
  const e = timeToMinutes(end);
  const len = (e - s + DAY_MINUTES) % DAY_MINUTES || DAY_MINUTES;
  const crosses = e <= s;
  const bands = (
    s < e
      ? [{ from: s, to: e }]
      : [
          { from: 0, to: e },
          { from: s, to: DAY_MINUTES },
        ]
  ).filter((b) => b.to > b.from);
  const inQuiet = s < e ? nowMin >= s && nowMin < e : nowMin >= s || nowMin < e;
  const gaps = (
    s < e
      ? [
          { from: 0, to: s },
          { from: e, to: DAY_MINUTES },
        ]
      : [{ from: e, to: s }]
  ).filter((g) => g.to > g.from);

  const longestBand = [...bands].sort((a, b) => b.to - b.from - (a.to - a.from))[0];
  const longestGap = [...gaps].sort((a, b) => b.to - b.from - (a.to - a.from))[0];
  const h = Math.floor(len / 60);
  const m = len % 60;
  const lenText = `共 ${[h ? `${h} 小时` : '', m ? `${m} 分` : ''].filter(Boolean).join(' ')}`;

  return {
    bands,
    crosses,
    lenText,
    inQuiet,
    quietLabel: longestBand ? labelAt(longestBand, nowMin, 150) : null,
    normalLabel: longestGap ? labelAt(longestGap, nowMin, 180) : null,
  };
}

export function diffPrefs(draft: NotifyPrefs, saved: NotifyPrefs): string[] {
  const out: string[] = [];
  if (draft.mode !== saved.mode || (draft.mode === 'digest' && draft.digestTime !== saved.digestTime)) {
    out.push('推送方式');
  }
  if (
    draft.quietEnabled !== saved.quietEnabled ||
    (draft.quietEnabled && (draft.quietStart !== saved.quietStart || draft.quietEnd !== saved.quietEnd))
  ) {
    out.push('免打扰时段');
  }
  for (const r of PUSH_RULES) {
    if (draft[r.key] !== saved[r.key]) out.push(r.label);
  }
  return out;
}

export interface PreviewCopy {
  badge: string;
  title: string;
  body: string;
  caption: string;
}

export function buildPreviewCopy(prefs: NotifyPrefs, sampleShow?: string | null): PreviewCopy {
  const show = sampleShow?.trim() ? `《${sampleShow.trim()}》` : '《片名》';
  if (prefs.mode === 'digest') {
    return {
      badge: '每日汇总样式',
      title: '今天更新了 3 部剧',
      body: `${show} 新出 2 集，其余 2 部剧也有更新，点开查看全部。`,
      caption: `每天 ${prefs.digestTime} 合并推送一条；线路异常仍保持实时提醒。`,
    };
  }
  return {
    badge: '实时样式',
    title: `${show}更新至第 18 集`,
    body: '新出 2 集。你看到第 12 集，点开接着看。',
    caption: prefs.quietEnabled
      ? `免打扰（${prefs.quietStart}–${prefs.quietEnd}）期间暂存，结束后合并推一条「免打扰期间更新了 3 部剧」。`
      : '确认新集可播后立刻送达；开启免打扰可在夜间先暂存、次日合并推送。',
  };
}

export interface SummaryParts {
  count: number;
  modeText: string;
  quietText: string;
}

export function buildSummaryParts(prefs: NotifyPrefs, activeChannelCount: number): SummaryParts {
  return {
    count: activeChannelCount,
    modeText: prefs.mode === 'digest' ? `每天 ${prefs.digestTime} 汇总` : '实时推送',
    quietText: prefs.quietEnabled ? `${prefs.quietStart}–${prefs.quietEnd} 免打扰` : '免打扰未开启',
  };
}

export type StatusTone = 'ok' | 'warn' | 'muted';

export function channelItemState(
  c: PushChannelInfo,
  agoFn: (iso: string) => string,
): { cls: StatusTone; text: string } {
  if (!c.verified) {
    return { cls: 'warn', text: c.lastError ? `待验证 · ${c.lastError}` : '待验证：输入邮件里的 6 位验证码' };
  }
  if (!c.enabled) return { cls: 'muted', text: '已停用' };
  if (c.lastError) return { cls: 'warn', text: `上次推送失败 · ${c.lastError}` };
  if (c.lastOkAt) return { cls: 'ok', text: `正常 · ${agoFn(c.lastOkAt)}送达` };
  return { cls: 'muted', text: '已添加，还没推送过' };
}

export function formatViaTags(
  n: NotificationItem,
  mode: NotifyPrefs['mode'],
): { cls: 'ok' | 'wait' | 'muted'; text: string }[] {
  if (n.push === 'pending') {
    return [{ cls: 'wait', text: mode === 'digest' ? '等每日汇总' : '等免打扰结束' }];
  }
  if (n.push === 'skipped' || !n.deliveredVia.length) {
    return [{ cls: 'muted', text: '只在站内信' }];
  }
  return n.deliveredVia.map((v) => ({ cls: 'ok', text: `${v} ✓` }));
}
