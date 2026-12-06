type StorageKind = 'local' | 'session';

function target(kind: StorageKind): Storage | null {
  try {
    const g = globalThis as { localStorage?: Storage; sessionStorage?: Storage };
    return (kind === 'session' ? g.sessionStorage : g.localStorage) ?? null;
  } catch {
    return null;
  }
}

/** 安全读取浏览器存储（无痕模式 / 禁用存储 / 配额异常时不抛错） */
export function storageGet(key: string, kind: StorageKind = 'local'): string | null {
  try {
    return target(kind)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function storageSet(key: string, value: string, kind: StorageKind = 'local'): void {
  try {
    target(kind)?.setItem(key, value);
  } catch {
    // 忽略配额超限或隐私模式拒绝写入
  }
}

export function storageRemove(key: string, kind: StorageKind = 'local'): void {
  try {
    target(kind)?.removeItem(key);
  } catch {
    // 忽略隐私模式拒绝访问
  }
}
