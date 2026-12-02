export type CellState = 'seen' | 'fresh' | 'aired' | 'future';

export interface WindowCell {
  ep: number;
  state: CellState;
}

export interface WindowRange {
  start: number;
  end: number;
  label: string;
}

export function totalEpsOf(latestEp: number | null, totalEps: number | null): number {
  return Math.max(totalEps ?? 0, latestEp ?? 0, 0);
}

export function initialWindowStart(seenEp: number, latestEp: number, total: number, pageSize: number): number {
  if (total <= pageSize) return 1;
  const maxStart = Math.max(1, total - pageSize + 1);
  if (latestEp > 0 && seenEp >= latestEp) return Math.max(1, Math.min(maxStart, latestEp - pageSize + 1));
  if (seenEp <= 0) return 1;
  const aligned = Math.floor((seenEp - 1) / pageSize) * pageSize + 1;
  return Math.max(1, Math.min(maxStart, aligned));
}

export function shiftWindowStart(currentStart: number, dir: -1 | 1, total: number, pageSize: number): number {
  const maxStart = Math.max(1, total - pageSize + 1);
  return Math.max(1, Math.min(maxStart, currentStart + dir * pageSize));
}

export function latestWindowStart(latestEp: number, total: number, pageSize: number): number {
  if (total <= pageSize) return 1;
  const maxStart = Math.max(1, total - pageSize + 1);
  const anchor = Math.max(1, latestEp) - pageSize + 1;
  return Math.max(1, Math.min(maxStart, anchor));
}

export function windowCells(input: {
  start: number;
  pageSize: number;
  seenEp: number;
  latestEp: number;
  freshEps: number;
  total: number;
}): WindowCell[] {
  const { start, pageSize, seenEp, latestEp, freshEps, total } = input;
  if (total <= 0) return [];
  const end = Math.min(total, start + pageSize - 1);
  const out: WindowCell[] = [];
  for (let ep = start; ep <= end; ep++) {
    let state: CellState;
    if (ep <= seenEp) state = 'seen';
    else if (ep <= latestEp && ep > latestEp - freshEps) state = 'fresh';
    else if (ep <= latestEp) state = 'aired';
    else state = 'future';
    out.push({ ep, state });
  }
  return out;
}

/** 点击第 clickedEp 集格子后的目标已看集数；未播集返回 null，二次点击当前已看末集回退 1 集 */
export function nextSeenTarget(clickedEp: number, currentSeenEp: number, latestEp: number): number | null {
  if (clickedEp < 1 || clickedEp > latestEp) return null;
  if (clickedEp === currentSeenEp) return clickedEp - 1;
  return clickedEp;
}

/** 移动端半屏抽屉分段跳转胶囊（超长剧集自动浓缩为首段 + 中段/当前段 + 最新段） */
export function windowRanges(total: number, pageSize: number, currentStart: number): WindowRange[] {
  if (total <= pageSize) return [];
  const all: WindowRange[] = [];
  for (let s = 1; s <= total; s += pageSize) {
    const end = Math.min(total, s + pageSize - 1);
    all.push({ start: s, end, label: `${s}–${end}` });
  }
  const latestStart = Math.max(1, total - pageSize + 1);
  const latestRange: WindowRange = { start: latestStart, end: total, label: `最新 ${latestStart}–${total}` };

  if (all.length <= 4) {
    return all.map((r, i) => (i === all.length - 1 ? { ...r, label: `最新 ${r.start}–${r.end}` } : r));
  }

  const picked: WindowRange[] = [all[0]!, all[1]!];
  const midStart = Math.floor(total / 2 / pageSize) * pageSize + 1;
  const activeStart =
    currentStart > all[1]!.end && currentStart < latestStart
      ? currentStart
      : midStart > all[1]!.end && midStart < latestStart
        ? midStart
        : null;
  if (activeStart != null) {
    const end = Math.min(total, activeStart + pageSize - 1);
    picked.push({ start: activeStart, end, label: `${activeStart}–${end}` });
  }
  picked.push(latestRange);
  return picked;
}

export function progressBars(seenEp: number, latestEp: number, freshEps: number, total: number) {
  const safeTotal = Math.max(total, 1);
  const pct = (n: number) => `${Math.min(100, Math.max(0, (n / safeTotal) * 100))}%`;
  return {
    aired: pct(latestEp),
    seen: pct(seenEp),
    freshLeft: pct(Math.max(0, latestEp - freshEps)),
    fresh: pct(freshEps),
  };
}
