/** 把秒数格式化为 m:ss 或 h:mm:ss */
export function fmtClock(sec: number): string {
  const s = Number.isFinite(sec) ? Math.max(0, Math.floor(sec)) : 0;
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** 解析 "1:30"、"01:30"、"1:02:13" 或纯秒数 "90"（支持中文冒号） */
export function parseClock(raw: string): number | null {
  const s = raw.trim().replace(/：/g, ':');
  if (!s) return 0;
  if (/^\d+$/.test(s)) return Number(s);
  const parts = s.split(':');
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
  return parts.reduce((acc, p) => acc * 60 + Number(p), 0);
}

/** 限制片头/片尾跳过时长，避免误设超过片长 45% */
export function clampSkip(sec: number, dur: number): number {
  const max = Number.isFinite(dur) && dur > 60 ? Math.floor(dur * 0.45) : 3600;
  const val = Number.isFinite(sec) ? Math.round(sec) : 0;
  return Math.max(0, Math.min(val, max));
}
