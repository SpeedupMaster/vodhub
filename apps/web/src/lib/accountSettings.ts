export interface PasswordStrength {
  n: 0 | 1 | 2 | 3 | 4;
  text: string;
}

/** 密码强度评估：结合长度与字符种类，0–4 级 */
export function evalPasswordStrength(password: string): PasswordStrength {
  if (!password) return { n: 0, text: '至少 8 位' };
  if (password.length < 8) return { n: 1, text: `太短，还差 ${8 - password.length} 位` };
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(password)).length;
  const n = Math.min(4, 1 + (password.length >= 12 ? 1 : 0) + (kinds >= 2 ? 1 : 0) + (kinds >= 3 ? 1 : 0)) as
    | 1
    | 2
    | 3
    | 4;
  const labels = ['', '偏弱', '一般', '还不错', '很强'] as const;
  return { n, text: labels[n] };
}

/** 切换隐藏分类列表：如果已经是最后一个可见分类则拒绝隐藏 */
export function toggleHiddenCategory(hidden: readonly string[], slug: string, allSlugs: readonly string[]): string[] {
  if (hidden.includes(slug)) {
    return hidden.filter((s) => s !== slug);
  }
  const visibleCount = allSlugs.filter((s) => !hidden.includes(s)).length;
  if (visibleCount <= 1) return [...hidden];
  return [...hidden, slug];
}

export function roleLabel(u: { owner: boolean; role: string }): '站长' | '管理员' | '成员' {
  if (u.owner) return '站长';
  return u.role === 'admin' ? '管理员' : '成员';
}

export function avatarInitial(displayName: string, username: string): string {
  const raw = (displayName || username || '?').trim();
  return (raw.slice(0, 1) || '?').toUpperCase();
}

const offsetFmtCache = new Map<string, Intl.DateTimeFormat>();
const clockFmtCache = new Map<string, Intl.DateTimeFormat>();

function getOffsetFmt(zone: string): Intl.DateTimeFormat {
  let fmt = offsetFmtCache.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' });
    offsetFmtCache.set(zone, fmt);
  }
  return fmt;
}

function getClockFmt(zone: string): Intl.DateTimeFormat {
  let fmt = clockFmtCache.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    clockFmtCache.set(zone, fmt);
  }
  return fmt;
}

/** 时区当前的 UTC 偏移，如 UTC+8 / UTC-8 / UTC+0 */
export function utcOffsetLabel(zone: string, at: Date = new Date()): string {
  try {
    const part = getOffsetFmt(zone)
      .formatToParts(at)
      .find((p) => p.type === 'timeZoneName');
    const v = part?.value.replace('GMT', 'UTC') || 'UTC';
    return v === 'UTC' ? 'UTC+0' : v;
  } catch {
    return '';
  }
}

export function formatClockInZone(zone: string, at: Date = new Date()): string {
  try {
    const parts = getClockFmt(zone).formatToParts(at);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    return `${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
  } catch {
    return '';
  }
}

export function isMobileDeviceName(device: string): boolean {
  return /android|ios|iphone|ipad|手机|mobile/i.test(device);
}
