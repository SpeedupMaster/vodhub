/**
 * 数量不固定的海报块（为你推荐、相似影片，最多 12 部）裁成整行。
 * 海报网格是 6 / 4 / 3 列：12 部三种列数都排满；6–11 部取 6 部并标成 one-row
 * （4 列时 CSS 只显示前 4 部）；不足 6 部的原样显示。
 */
export function fitRows<T>(items: T[]): { items: T[]; oneRow: boolean } {
  if (items.length >= 12) return { items: items.slice(0, 12), oneRow: false };
  if (items.length >= 6) return { items: items.slice(0, 6), oneRow: true };
  return { items, oneRow: false };
}
