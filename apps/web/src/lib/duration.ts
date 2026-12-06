/** 观看时长：不到 1 小时显示分钟，否则显示小时（100 小时以上取整） */
export function dur(sec: number): { n: string; unit: string } {
  if (sec < 3600) return { n: String(Math.round(sec / 60)), unit: '分钟' };
  const h = sec / 3600;
  return { n: h >= 100 ? String(Math.round(h)) : h.toFixed(1), unit: '小时' };
}

export function durText(sec: number) {
  const d = dur(sec);
  return `${d.n} ${d.unit}`;
}

export const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

const parse = (d: string) => new Date(`${d}T00:00:00Z`);
/** 'YYYY-MM-DD' 是星期几，0 = 周一 */
export const weekdayOf = (d: string) => (parse(d).getUTCDay() + 6) % 7;
export const monthDay = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
export const dateLong = (d: string) =>
  `${Number(d.slice(5, 7))} 月 ${Number(d.slice(8, 10))} 日 ${WEEKDAYS[weekdayOf(d)]}`;
export const daysBetween = (a: string, b: string) => Math.round((parse(b).getTime() - parse(a).getTime()) / 86400_000);
