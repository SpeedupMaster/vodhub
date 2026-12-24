import { describe, expect, it } from 'vitest';
import {
  analyzeAds,
  dirTemplate,
  filterMediaPlaylist,
  isSafeRegexPattern,
  isSequential,
  type MediaPlaylist,
  parsePlaylist,
  serializeMaster,
} from '../src/hls.ts';

const BASE = 'https://cdn.example.com/20261101/AbCd/1000kb/hls/index.m3u8';

/** 生成正片分片行 */
function main(from: number, to: number, dur = '4.000') {
  const out: string[] = [];
  for (let i = from; i < to; i++) out.push(`#EXTINF:${dur},`, `xyz${String(i).padStart(4, '0')}.ts`);
  return out;
}
const ad = (n: number, host = 'https://ad.example.net/ad/v3/') => {
  const out: string[] = [];
  for (let i = 1; i <= n; i++) out.push('#EXTINF:3.000,', `${host}a${i}.ts`);
  return out;
};
const m3u8 = (...lines: string[][]) =>
  [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:4',
    '#EXT-X-MEDIA-SEQUENCE:0',
    ...lines.flat(),
    '#EXT-X-ENDLIST',
  ].join('\n');
const DISC = ['#EXT-X-DISCONTINUITY'];

const media = (text: string, base = BASE) => parsePlaylist(text, base) as MediaPlaylist;

describe('parsePlaylist', () => {
  it('解析 media playlist，相对地址转为绝对地址', () => {
    const p = media(m3u8(main(0, 3)));
    expect(p.kind).toBe('media');
    expect(p.header).toContain('#EXT-X-TARGETDURATION:4');
    expect(p.footer).toEqual(['#EXT-X-ENDLIST']);
    expect(p.segments).toHaveLength(3);
    expect(p.segments[0]).toMatchObject({
      uri: 'https://cdn.example.com/20261101/AbCd/1000kb/hls/xyz0000.ts',
      duration: 4,
      discontinuity: false,
    });
  });

  it('解析 master playlist', () => {
    const text = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720',
      '720/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=200000',
      '/low/index.m3u8',
    ].join('\n');
    const p = parsePlaylist(text, 'https://cdn.example.com/v/master.m3u8');
    expect(p.kind).toBe('master');
    if (p.kind !== 'master') return;
    expect(p.variants).toEqual([
      { uri: 'https://cdn.example.com/v/720/index.m3u8', bandwidth: 800000, resolution: '1280x720' },
      { uri: 'https://cdn.example.com/low/index.m3u8', bandwidth: 200000, resolution: null },
    ]);
    const out = serializeMaster(p, (u) => `/proxy?u=${encodeURIComponent(u)}`);
    expect(out).toContain('/proxy?u=https%3A%2F%2Fcdn.example.com%2Fv%2F720%2Findex.m3u8');
    expect(out).toContain('#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720');
  });

  it('拒绝不是 m3u8 的内容', () => {
    expect(() => parsePlaylist('<html></html>', BASE)).toThrow('EXTM3U');
  });
});

describe('辅助函数', () => {
  it('目录模板把数字归一', () => {
    expect(dirTemplate('https://a.com/20261101/AbCd/1000kb/hls/x1.ts')).toBe('/#/AbCd/#kb/hls/');
    expect(dirTemplate('https://a.com/v/url_462/seg.ts')).toBe(dirTemplate('https://a.com/v/url_463/seg.ts'));
  });

  it('序号连续判断', () => {
    expect(isSequential('https://a.com/h/xyz0012.ts', 'https://a.com/h/xyz0013.ts')).toBe(true);
    expect(isSequential('https://a.com/h/xyz0012.ts', 'https://a.com/h/xyz0014.ts')).toBe(false);
    expect(isSequential('https://a.com/v/url_465/s_7.ts', 'https://a.com/v/url_466/s_7.ts')).toBe(true);
    expect(isSequential('https://a.com/h/xyz0012.ts', 'https://b.com/h/xyz0013.ts')).toBe(false);
  });
});

describe('analyzeAds', () => {
  it('移除插在正片中间、域名和路径都不同的广告段', () => {
    const p = media(m3u8(main(0, 30), DISC, ad(5), DISC, main(30, 300)));
    const { text, report } = filterMediaPlaylist(p);
    const g = report.groups[1]!;
    expect(g.hits.map((h) => h.rule)).toEqual(['R1', 'R2', 'R3', 'R4', 'R5']);
    expect(g.score).toBe(130);
    expect(report).toMatchObject({ removedGroups: 1, removedSegments: 5, removedSec: 15, skipped: null });
    expect(text).not.toContain('ad.example.net');
    expect(text).toContain(
      'xyz0029.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:4.000,\nhttps://cdn.example.com/20261101/AbCd/1000kb/hls/xyz0030.ts',
    );
    expect(text.trimEnd().endsWith('#EXT-X-ENDLIST')).toBe(true);
  });

  it('同域名不同目录的广告也能识别（R1 + R3 + R4 + R5）', () => {
    const p = media(m3u8(main(0, 30), DISC, ad(4, '/ts/cm/'), DISC, main(30, 300)));
    const g = analyzeAds(p).groups[1]!;
    expect(g.hits.map((h) => h.rule)).toEqual(['R1', 'R3', 'R4', 'R5']);
    expect(g.removed).toHaveLength(4);
  });

  it('正片本身的多个 DISCONTINUITY 不会误删', () => {
    const p = media(m3u8(main(0, 100), DISC, main(100, 110, '3.000'), DISC, main(110, 300)));
    const report = analyzeAds(p);
    expect(report.groups[1]!.score).toBeLessThan(60);
    expect(report.removedSegments).toBe(0);
  });

  it('首尾短广告（异域异目录）可直接移除，长首尾段或同域非重复首尾段仍受保护', () => {
    // 1. 异域异目录、未重复的短片头/片尾广告（<= 60s）也会被移除，并清理开头的 DISCONTINUITY
    const shortEdge = media(
      m3u8(ad(3, 'https://ad.example.net/pre/'), DISC, main(0, 200), DISC, ad(2, 'https://ad.example.net/post/')),
    );
    const { text, report } = filterMediaPlaylist(shortEdge);
    expect(report.groups[0]!.removed).toEqual([0, 1, 2]);
    expect(report.groups[2]!.removed).toEqual([203, 204]);
    expect(report.removedGroups).toBe(2);
    expect(report.removedSegments).toBe(5);
    expect(text).not.toContain('ad.example.net');
    expect(text).not.toMatch(/#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-DISCONTINUITY/);

    // 2. 同域不同目录、未重复的首尾段（如片头/片尾）保持受保护，不误删
    const sameHostEdge = media(m3u8(ad(4, '/intro/'), DISC, main(0, 200), DISC, ad(4, '/outro/')));
    expect(analyzeAds(sameHostEdge).removedSegments).toBe(0);

    // 3. 异域异目录但超过 60s 且未重复的首尾段（如分卷/长片头）受首尾保护，只有自定义规则能删
    const longEdge = media(
      m3u8(ad(25, 'https://ad.example.net/p1/'), DISC, main(0, 400), DISC, ad(25, 'https://ad.example.net/p2/')),
    );
    const longReport = analyzeAds(longEdge);
    expect(longReport.groups[0]!.score).toBeGreaterThanOrEqual(60);
    expect(longReport.removedSegments).toBe(0);
    const withRule = analyzeAds(longEdge, {
      rules: [{ id: 1, name: '广告域名', kind: 'host', pattern: 'example.net', points: 100 }],
    });
    expect(withRule.groups[0]!.removed).toHaveLength(25);
    expect(withRule.groups[2]!.removed).toHaveLength(25);
    expect(withRule.groups[0]!.hits[0]).toMatchObject({ rule: 'C1', detail: '广告域名' });
  });

  it('片内重复出现的广告段命中 R6，同域片尾/片头重复广告也能移除', () => {
    // 模拟 ikun / 魔都同域重复广告：片头、片中、片尾插入完全相同的 6 个分片，且正片时长不固定（无 R2/R4/R5）
    const sameHostAd = [
      '#EXTINF:3.000,',
      'https://cdn.example.com/20261119/AdClip01/10000kb/hls/a1.ts',
      '#EXTINF:3.000,',
      'https://cdn.example.com/20261119/AdClip01/10000kb/hls/a2.ts',
      '#EXTINF:5.000,',
      'https://cdn.example.com/20261119/AdClip01/10000kb/hls/a3.ts',
      '#EXTINF:3.000,',
      'https://cdn.example.com/20261119/AdClip01/10000kb/hls/a4.ts',
      '#EXTINF:3.000,',
      'https://cdn.example.com/20261119/AdClip01/10000kb/hls/a5.ts',
      '#EXTINF:0.640,',
      'https://cdn.example.com/20261119/AdClip01/10000kb/hls/a6.ts',
    ];
    const variedMain = (from: number, to: number) => {
      const durs = ['2.500', '3.000', '4.500', '5.000'];
      const out: string[] = [];
      for (let i = from; i < to; i++)
        out.push(`#EXTINF:${durs[i % durs.length]},`, `hash_${(i * 17 + 3).toString(16)}z.ts`);
      return out;
    };
    const p = media(
      m3u8(sameHostAd, DISC, variedMain(0, 60), DISC, sameHostAd, DISC, variedMain(60, 120), DISC, sameHostAd),
    );
    const report = analyzeAds(p);
    expect(report.groups[0]!.hits.map((h) => h.rule)).toEqual(['R1', 'R6']);
    expect(report.groups[2]!.hits.map((h) => h.rule)).toEqual(['R1', 'R3', 'R6']);
    expect(report.groups[4]!.hits.map((h) => h.rule)).toEqual(['R1', 'R6']);
    expect(report.removedGroups).toBe(3);
    expect(report.removedSegments).toBe(18);
    expect(report.skipped).toBeNull();
  });

  it('没有 DISCONTINUITY 时只有自定义规则生效', () => {
    const p = media(m3u8(main(0, 50), ['#EXTINF:3.000,', 'https://ad.example.net/x.ts'], main(50, 100)));
    expect(analyzeAds(p).removedSegments).toBe(0);
    const r = analyzeAds(p, { rules: [{ id: 2, name: 'x', kind: 'regex', pattern: '^https://ad\\.', points: 100 }] });
    expect(r.removedSegments).toBe(1);
  });

  it('低分自定义规则在首末段与无断点列表里未达阈值不误删，多条累计达阈值才删除', () => {
    // 1. 无 DISCONTINUITY 列表：单条 20 分规则（默认阈值 60）不删除
    const single = media(m3u8(main(0, 40), ['#EXTINF:3.000,', 'https://ad.example.net/promo/a1.ts'], main(40, 80)));
    const lowSingle = analyzeAds(single, {
      rules: [{ id: 10, name: '低分域名', kind: 'host', pattern: 'ad.example.net', points: 20 }],
    });
    expect(lowSingle.removedSegments).toBe(0);
    // 两条规则累计 30 + 30 >= 60 才删除命中分片
    const sumSingle = analyzeAds(single, {
      rules: [
        { id: 10, name: '域名', kind: 'host', pattern: 'ad.example.net', points: 30 },
        { id: 11, name: '路径', kind: 'path', pattern: '/promo/', points: 30 },
      ],
    });
    expect(sumSingle.removedSegments).toBe(1);

    // 2. 受首尾保护的长首末段（未重复）：单条 20 分规则不删除，累计 >= 60 才删除
    const edge = media(
      m3u8(
        ad(25, 'https://ad.example.net/ad/v3/p1/'),
        DISC,
        main(0, 500),
        DISC,
        ad(25, 'https://ad.example.net/ad/v3/p2/'),
      ),
    );
    const lowEdge = analyzeAds(edge, {
      rules: [{ id: 12, name: '低分域名', kind: 'host', pattern: 'example.net', points: 20 }],
    });
    expect(lowEdge.removedSegments).toBe(0);
    const sumEdge = analyzeAds(edge, {
      rules: [
        { id: 12, name: '域名', kind: 'host', pattern: 'example.net', points: 30 },
        { id: 13, name: '路径', kind: 'path', pattern: '/ad/v3/', points: 30 },
      ],
    });
    expect(sumEdge.removedSegments).toBe(50);
  });

  it('短剧/动漫插片头片中片尾广告（约 12%）正常过滤，移除比例超过 20% 判定异常不过滤', () => {
    // 约 450s 短集插 3 段 18s 广告（54 / 454 ≈ 11.9%），不应被默认 20% 上限误跳过
    const shortEp = media(m3u8(ad(6), DISC, main(0, 50), DISC, ad(6), DISC, main(50, 100), DISC, ad(6)));
    const shortRes = filterMediaPlaylist(shortEp);
    expect(shortRes.report.skipped).toBeNull();
    expect(shortRes.report.removedGroups).toBe(3);

    // 移除时长 60s / 220s ≈ 27% > 20%，判定异常不过滤
    const p = media(m3u8(main(0, 20), DISC, ad(20), DISC, main(20, 40)));
    const { report, text } = filterMediaPlaylist(p);
    expect(report.skipped).toMatch(/超过全片的 20%/);
    expect(report.removedSegments).toBe(0);
    expect(text).toContain('ad.example.net');
  });

  it('阈值可调', () => {
    const p = media(m3u8(main(0, 100), DISC, main(100, 110, '3.000'), DISC, main(110, 300)));
    expect(analyzeAds(p, { threshold: 30 }).groups[1]!.removed).toHaveLength(10);
  });

  it('分片分散在不同目录（每个分片一个目录）时也能识别', () => {
    const seg = (i: number) => ['#EXTINF:10.000,', `https://test.example/x/url_0/url_${462 + i}/stream_hd_7.ts`];
    const lines = [
      ...Array.from({ length: 4 }, (_, i) => seg(i)).flat(),
      ...DISC,
      '#EXTINF:4.310,',
      'https://test.example/pts_shift/media-a_0.ts',
      '#EXTINF:4.800,',
      'https://test.example/pts_shift/media-a_1.ts',
      ...DISC,
      ...Array.from({ length: 60 }, (_, i) => seg(i + 4)).flat(),
    ];
    const r = analyzeAds(media(m3u8(lines)));
    expect(r.groups[1]!.hits.map((h) => h.rule)).toEqual(['R1', 'R3', 'R4', 'R5']);
    expect(r.removedSegments).toBe(2);
  });

  it('删除带 KEY 的广告段后，补回正片的 KEY', () => {
    const key = '#EXT-X-KEY:METHOD=AES-128,URI="key.key"';
    const adKey = '#EXT-X-KEY:METHOD=AES-128,URI="https://ad.example.net/k.key"';
    const p = media(m3u8([key], main(0, 50), DISC, [adKey], ad(3), DISC, [key], main(50, 300)));
    const { text, report } = filterMediaPlaylist(p);
    expect(report.removedSegments).toBe(3);
    expect(text).not.toContain('ad.example.net');
    // 正片 KEY 已转成绝对地址，且只在开头出现一次（删掉广告后两段 KEY 相同，不必重复）
    expect(text.match(/#EXT-X-KEY/g)).toHaveLength(1);
    expect(text).toContain('URI="https://cdn.example.com/20261101/AbCd/1000kb/hls/key.key"');
  });

  it('广告段改了 KEY 而正片没有重新声明时，补上 METHOD=NONE 之外的原 KEY', () => {
    const adKey = '#EXT-X-KEY:METHOD=AES-128,URI="https://ad.example.net/k.key"';
    const p = media(m3u8(main(0, 50), DISC, [adKey], ad(3), DISC, ['#EXT-X-KEY:METHOD=NONE'], main(50, 300)));
    const { text } = filterMediaPlaylist(p);
    expect(text).not.toContain('#EXT-X-KEY');
  });
});

describe('自定义广告正则 ReDoS 防护', () => {
  it('允许常见安全的去广告正则', () => {
    const safe = [
      '^https://ad\\.',
      '/pts_shift/.*\\.ts$',
      '(?:ad|ads|promo)/\\d+\\.ts',
      'https?://[^/]+/ad_\\d{1,4}\\.ts',
      '^https?://(?:cdn\\d*\\.)?example\\.com/ads/',
      '/(?:ad|cm)[_-]?\\d+\\.ts$',
    ];
    for (const p of safe) expect(isSafeRegexPattern(p), p).toBe(true);
  });

  it('拒绝嵌套量词、重叠分支、反向引用、超长与非法正则', () => {
    const unsafe = [
      '',
      '([',
      'a'.repeat(301),
      '(a+)+',
      '(a+)*',
      '(.*)+',
      '(.+)+',
      '(a*)+',
      '([a-z]+)+',
      '(a+){2,}',
      '((a+)b)+',
      '(a?)+',
      '(a|a)+',
      '(a|aa)+',
      '(\\w|\\d)+',
      '(.|a)+',
      '(a+)\\1',
      '(?<g>a+)\\k<g>',
      'a.*.*b',
      'a.*b.*c.*d',
      'a{1,200}',
    ];
    for (const p of unsafe) expect(isSafeRegexPattern(p), p).toBe(false);
  });

  it('analyzeAds 自动忽略危险正则且对超长 URI 截断保护', () => {
    const longSeg = `https://cdn.example.com/${'a'.repeat(5000)}/seg.ts`;
    const p = media(m3u8(main(0, 10), ['#EXTINF:3.000,', longSeg], main(10, 20)));
    const t0 = performance.now();
    const r = analyzeAds(p, {
      rules: [
        { id: 1, name: '危险规则', kind: 'regex', pattern: '(a+)+$', points: 100 },
        { id: 2, name: '末尾标记', kind: 'regex', pattern: 'seg\\.ts$', points: 100 },
      ],
    });
    expect(performance.now() - t0).toBeLessThan(100);
    // 危险规则被忽略，且超长 URI 在 2048 字符处截断，末尾 seg.ts 不会匹配
    expect(r.removedSegments).toBe(0);
  });
});
