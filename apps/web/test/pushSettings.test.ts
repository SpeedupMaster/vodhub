import type { NotificationItem, NotifyPrefs, PushChannelInfo } from '@vodhub/shared';
import { describe, expect, it } from 'vitest';
import {
  buildPreviewCopy,
  buildSummaryParts,
  channelItemState,
  computeQuietTimeline,
  diffPrefs,
  formatViaTags,
} from '../src/lib/pushSettings.ts';

const basePrefs: NotifyPrefs = {
  mode: 'realtime',
  digestTime: '20:00',
  quietEnabled: false,
  quietStart: '23:00',
  quietEnd: '08:00',
  finishedAlert: true,
  onlineAlert: true,
  lineAlert: false,
  systemAlert: true,
};

describe('pushSettings 纯逻辑', () => {
  it('跨零点免打扰时间轴拆成两段，正确判断当前是否在免打扰内并避让标签', () => {
    const tl = computeQuietTimeline('23:00', '08:00', 4 * 60 + 18); // 04:18
    expect(tl.crosses).toBe(true);
    expect(tl.bands).toEqual([
      { from: 0, to: 480 },
      { from: 1380, to: 1440 },
    ]);
    expect(tl.lenText).toBe('共 9 小时');
    expect(tl.inQuiet).toBe(true);
    // nowMin=258 落在 [0, 480] 中点 240 附近，quietLabel 应避让离开 nowMin 至少 60 分钟或隐藏
    if (tl.quietLabel !== null) {
      expect(Math.abs(tl.quietLabel - 258)).toBeGreaterThanOrEqual(60);
    }
    expect(tl.normalLabel).not.toBeNull();
  });

  it('同日免打扰时间轴只产生一段并格式化小时与分钟', () => {
    const tl = computeQuietTimeline('12:30', '14:00', 10 * 60);
    expect(tl.crosses).toBe(false);
    expect(tl.bands).toEqual([{ from: 750, to: 840 }]);
    expect(tl.lenText).toBe('共 1 小时 30 分');
    expect(tl.inQuiet).toBe(false);
  });

  it('diffPrefs 精确识别改动的规则项', () => {
    expect(diffPrefs(basePrefs, basePrefs)).toEqual([]);
    const changed: NotifyPrefs = {
      ...basePrefs,
      mode: 'digest',
      quietEnabled: true,
      lineAlert: true,
    };
    expect(diffPrefs(changed, basePrefs)).toEqual(['推送方式', '免打扰时段', '线路异常提醒']);
  });

  it('buildPreviewCopy 随实时/汇总与免打扰开关实时联动', () => {
    const realQuiet = buildPreviewCopy({ ...basePrefs, mode: 'realtime', quietEnabled: true }, '独一无二的浪漫');
    expect(realQuiet.badge).toBe('实时样式');
    expect(realQuiet.title).toContain('独一无二的浪漫');
    expect(realQuiet.caption).toContain('23:00–08:00');

    const digest = buildPreviewCopy({ ...basePrefs, mode: 'digest', digestTime: '21:30' });
    expect(digest.badge).toBe('每日汇总样式');
    expect(digest.title).toContain('3 部剧');
    expect(digest.caption).toContain('21:30');
  });

  it('buildSummaryParts 输出通道数、推送方式与免打扰摘要', () => {
    const s = buildSummaryParts({ ...basePrefs, mode: 'digest', digestTime: '20:00', quietEnabled: true }, 2);
    expect(s.count).toBe(2);
    expect(s.modeText).toBe('每天 20:00 汇总');
    expect(s.quietText).toBe('23:00–08:00 免打扰');
  });

  it('channelItemState 与 formatViaTags 映射语义状态与送达渠道', () => {
    const ch: PushChannelInfo = {
      id: 1,
      kind: 'bark',
      name: 'Bark',
      summary: 'https://api.day.app/abc',
      enabled: true,
      verified: true,
      lastOkAt: '2026-12-05T00:00:00Z',
      lastError: null,
      createdAt: '2026-12-01T00:00:00Z',
    };
    expect(channelItemState(ch, () => '3 小时前')).toEqual({ cls: 'ok', text: '正常 · 3 小时前送达' });
    expect(channelItemState({ ...ch, verified: false }, () => '')).toEqual({
      cls: 'warn',
      text: '待验证：输入邮件里的 6 位验证码',
    });

    const item: NotificationItem = {
      id: 9,
      kind: 'episode',
      title: '测试',
      body: '',
      href: null,
      videoId: null,
      poster: null,
      readAt: null,
      push: 'pending',
      deliveredVia: [],
      createdAt: '2026-12-05T00:00:00Z',
    };
    expect(formatViaTags(item, 'digest')).toEqual([{ cls: 'wait', text: '等每日汇总' }]);
    expect(formatViaTags({ ...item, push: 'sent', deliveredVia: ['浏览器'] }, 'realtime')).toEqual([
      { cls: 'ok', text: '浏览器 ✓' },
    ]);
  });
});
