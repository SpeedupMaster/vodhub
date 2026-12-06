/**
 * 将大数组按批次切分，避免 PostgreSQL 单条语句参数超过 65,535 上限。
 */
export function chunk<T>(items: readonly T[], size = 5000): T[][] {
  if (items.length === 0) return [];
  const step = Math.max(1, Math.floor(size));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += step) {
    out.push(items.slice(i, i + step));
  }
  return out;
}
