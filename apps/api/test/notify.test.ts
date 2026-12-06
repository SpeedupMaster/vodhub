import { describe, expect, it } from 'vitest';
import { classify, seenFromHistory } from '../src/follow/service.ts';
import { Sealer } from '../src/notify/secrets.ts';
import { inQuietHours, latestDigestDue, mergeMessages } from '../src/notify/service.ts';

const at = (h: number, m = 0) => new Date(2026, 10, 22, h, m).getTime();

describe('免打扰与每日汇总', () => {
  const quiet = { quietEnabled: true, quietStart: '23:00', quietEnd: '08:00' };

  it('跨午夜的免打扰时段', () => {
    expect(inQuietHours(quiet, at(23, 30))).toBe(true);
    expect(inQuietHours(quiet, at(3))).toBe(true);
    expect(inQuietHours(quiet, at(8))).toBe(false);
    expect(inQuietHours(quiet, at(22, 59))).toBe(false);
    expect(inQuietHours({ ...quiet, quietEnabled: false }, at(3))).toBe(false);
    expect(inQuietHours({ quietEnabled: true, quietStart: '12:00', quietEnd: '14:00' }, at(13))).toBe(true);
    expect(inQuietHours({ quietEnabled: true, quietStart: '12:00', quietEnd: '12:00' }, at(12))).toBe(false);
  });

  it('最近一次汇总时间点', () => {
    expect(latestDigestDue('20:00', at(21))).toBe(at(20));
    expect(latestDigestDue('20:00', at(20))).toBe(at(20));
    expect(latestDigestDue('20:00', at(19, 59))).toBe(new Date(2026, 10, 21, 20, 0).getTime());
  });

  it('多条消息合并', () => {
    const rows = Array.from({ length: 8 }, (_, i) => ({ title: `《剧${i}》更新至第 ${i + 1} 集` }));
    const m = mergeMessages(rows, true);
    expect(m.title).toBe('追剧汇总 · 8 条更新');
    expect(m.body.split('\n')).toHaveLength(7);
    expect(m.body).toContain('…还有 2 条');
    expect(mergeMessages(rows.slice(0, 2), false).title).toBe('VodHub · 2 条新消息');
  });
});

describe('追剧列表分组', () => {
  const h = (epKey: string, positionSec: number, durationSec = 2400) => ({
    epKey,
    epLabel: `第${epKey.slice(1)}集`,
    positionSec,
    durationSec,
  });

  it('从观看记录推算看完的集数', () => {
    expect(seenFromHistory(null)).toBeNull();
    expect(seenFromHistory(h('n12', 2300))?.seen).toBe(12); // 只剩 100 秒算看完
    expect(seenFromHistory(h('n12', 600))?.seen).toBe(11);
    expect(seenFromHistory(h('s0', 2400))?.seen).toBe(1);
  });

  it('分组和主按钮', () => {
    expect(classify({ latestEp: 18, isFinished: false }, h('n12', 600))).toMatchObject({
      group: 'new',
      seenEp: 11,
      newEps: 7,
      cta: { label: '继续 第12集', epKey: 'n12' },
    });
    expect(classify({ latestEp: 18, isFinished: false }, h('n12', 2390)).cta).toEqual({
      label: '看 第 13 集',
      epKey: 'n13',
    });
    expect(classify({ latestEp: 18, isFinished: false }, h('n18', 2390))).toMatchObject({
      group: 'caught',
      newEps: 0,
      cta: null,
    });
    expect(classify({ latestEp: 24, isFinished: true }, h('n5', 2390)).group).toBe('finished');
    expect(classify({ latestEp: 24, isFinished: true }, null)).toMatchObject({
      group: 'finished',
      cta: { label: '开始看', epKey: null },
    });
    expect(classify({ latestEp: null, isFinished: false }, null)).toMatchObject({ group: 'caught', cta: null });
  });
});

describe('渠道配置加密', () => {
  it('加密后能解开，换密钥后解不开', () => {
    const a = new Sealer('secret-a');
    const sealed = a.seal({ url: 'https://api.day.app/KEY' });
    expect(sealed).not.toContain('KEY');
    expect(a.open(sealed)).toEqual({ url: 'https://api.day.app/KEY' });
    expect(new Sealer('secret-b').open(sealed)).toBeNull();
    expect(a.open('garbage')).toBeNull();
  });
});
