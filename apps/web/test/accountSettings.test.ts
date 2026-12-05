import { describe, expect, it } from 'vitest';
import {
  avatarInitial,
  evalPasswordStrength,
  formatClockInZone,
  isMobileDeviceName,
  roleLabel,
  toggleHiddenCategory,
  utcOffsetLabel,
} from '../src/lib/accountSettings.ts';

describe('accountSettings 纯逻辑', () => {
  it('evalPasswordStrength 按长度与字符种类给出 0-4 级强度', () => {
    expect(evalPasswordStrength('')).toEqual({ n: 0, text: '至少 8 位' });
    expect(evalPasswordStrength('12345')).toEqual({ n: 1, text: '太短，还差 3 位' });
    expect(evalPasswordStrength('abcdefgh')).toEqual({ n: 1, text: '偏弱' });
    expect(evalPasswordStrength('abcd1234')).toEqual({ n: 2, text: '一般' });
    expect(evalPasswordStrength('Abcd1234!')).toEqual({ n: 3, text: '还不错' });
    expect(evalPasswordStrength('Abcd1234!xyz')).toEqual({ n: 4, text: '很强' });
  });

  it('toggleHiddenCategory 保证至少保留一个可见分类', () => {
    const all = ['movie', 'tv', 'variety', 'anime'];
    expect(toggleHiddenCategory([], 'variety', all)).toEqual(['variety']);
    expect(toggleHiddenCategory(['variety'], 'variety', all)).toEqual([]);
    // 已隐藏 3 个，最后一个不允许再隐藏
    expect(toggleHiddenCategory(['tv', 'variety', 'anime'], 'movie', all)).toEqual(['tv', 'variety', 'anime']);
  });

  it('roleLabel 与 avatarInitial 输出正确身份与首字母', () => {
    expect(roleLabel({ owner: true, role: 'admin' })).toBe('站长');
    expect(roleLabel({ owner: false, role: 'admin' })).toBe('管理员');
    expect(roleLabel({ owner: false, role: 'user' })).toBe('成员');
    expect(avatarInitial('影迷站长', 'admin')).toBe('影');
    expect(avatarInitial('', 'admin')).toBe('A');
    expect(avatarInitial('', '')).toBe('?');
  });

  it('utcOffsetLabel 与 formatClockInZone 正确格式化时区偏移与时间', () => {
    expect(utcOffsetLabel('UTC')).toBe('UTC+0');
    const fixed = new Date('2026-12-05T13:05:00Z');
    expect(formatClockInZone('UTC', fixed)).toBe('12-05 13:05');
    expect(formatClockInZone('Asia/Shanghai', fixed)).toBe('12-05 21:05');
  });

  it('isMobileDeviceName 准确识别移动设备与桌面设备', () => {
    expect(isMobileDeviceName('Safari · iPhone')).toBe(true);
    expect(isMobileDeviceName('Chrome · Android')).toBe(true);
    expect(isMobileDeviceName('Chrome · Windows')).toBe(false);
  });
});
