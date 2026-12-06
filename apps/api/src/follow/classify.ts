import type { FollowItem } from '@vodhub/shared';
import type { watchHistory } from '../db/schema.ts';

type History = typeof watchHistory.$inferSelect;

/** 从观看记录推算已看完的集数：这一集看了九成以上（或只剩 2 分钟）算看完 */
export function seenFromHistory(
  h: Pick<History, 'epKey' | 'positionSec' | 'durationSec'> | null,
): { seen: number; current: number; done: boolean; kind: 'n' | 's' } | null {
  if (!h) return null;
  const m = /^([ns])(\d+)$/.exec(h.epKey);
  if (!m) return null;
  const kind = m[1] as 'n' | 's';
  const current = kind === 'n' ? Number(m[2]) : Number(m[2]) + 1;
  const done = h.durationSec > 0 && (h.positionSec / h.durationSec >= 0.9 || h.durationSec - h.positionSec <= 120);
  return { seen: done ? current : current - 1, current, done, kind };
}

/** 追剧列表的分组和主按钮 */
export function classify(
  v: { latestEp: number | null; isFinished: boolean },
  h: Pick<History, 'epKey' | 'epLabel' | 'positionSec' | 'durationSec'> | null,
): Pick<FollowItem, 'group' | 'seenEp' | 'newEps' | 'cta'> {
  const latest = v.latestEp ?? 0;
  const s = seenFromHistory(h);
  const seenEp = Math.min(s?.seen ?? 0, latest);
  const newEps = Math.max(0, latest - seenEp);
  const group: FollowItem['group'] = newEps === 0 ? 'caught' : v.isFinished ? 'finished' : 'new';
  let cta: FollowItem['cta'] = null;
  if (newEps > 0) {
    if (!h || !s) cta = { label: '开始看', epKey: null };
    else if (!s.done) cta = { label: `继续 ${h.epLabel}`, epKey: h.epKey };
    else if (s.kind === 'n') cta = { label: `看 第 ${s.current + 1} 集`, epKey: `n${s.current + 1}` };
    else cta = { label: '看下一集', epKey: `s${s.current}` };
  }
  return { group, seenEp, newEps, cta };
}
