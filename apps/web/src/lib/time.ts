/** “3 分钟前 / 2 小时前 / 昨天 20:15 / 11月3日” */
export function ago(iso: string, now = Date.now()): string {
  const t = new Date(iso);
  const diff = Math.max(0, now - t.getTime());
  const min = Math.floor(diff / 60_000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} 小时前`;
  const hm = t.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  if (h < 48) return `昨天 ${hm}`;
  return t.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}
