/**
 * 假的苹果 CMS 资源站数据，测试和本地演示（scripts/mock-cms.ts）共用。
 * 两个源有部分重叠的影片，用来验证跨源合并；片名都是虚构的。
 */

export const TEST_STREAM = 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8';

export interface MockVod {
  id: number;
  name: string;
  typeId: number;
  year: number;
  area: string;
  eps: number;
  remarks: string;
  time: string;
  actor?: string;
}

const CLASSES = [
  { type_id: 1, type_name: '电影', type_pid: 0 },
  { type_id: 2, type_name: '连续剧', type_pid: 0 },
  { type_id: 6, type_name: '动作片', type_pid: 1 },
  { type_id: 13, type_name: '国产剧', type_pid: 2 },
  { type_id: 3, type_name: '综艺', type_pid: 0 },
  { type_id: 4, type_name: '动漫', type_pid: 0 },
  { type_id: 34, type_name: '伦理片', type_pid: 1 },
];

const TITLES_TV = [
  '雾港来信',
  '长夜灯塔',
  '第七站台',
  '山海旧事',
  '深蓝回声',
  '逆光少年',
  '旧城夜话',
  '归途有灯',
  '半山听雨',
  '北纬三十度',
  '青衫故人',
  '不眠之海',
];
const TITLES_MOVIE = ['南方以南', '无光岭', '迟到的证人', '晚潮', '空城纪事'];

function pad(n: number) {
  return String(n).padStart(2, '0');
}

export function buildSource(which: 'a' | 'b'): MockVod[] {
  const list: MockVod[] = [];
  let id = which === 'a' ? 1000 : 5000;
  const tvTitles = which === 'a' ? TITLES_TV : TITLES_TV.slice(0, 6);
  tvTitles.forEach((name, i) => {
    const eps = which === 'a' ? 10 + i : 9 + i; // b 源落后一集
    list.push({
      id: id++,
      name: which === 'b' && i === 0 ? `${name} [TV版]` : name,
      typeId: 13,
      year: 2026 - (i % 3),
      area: '内地',
      eps,
      remarks: i % 4 === 3 ? `全${eps}集` : `更新至第${eps}集`,
      time: `2026-11-${pad(21 - (i % 5))} 20:${pad(i)}:00`,
      actor: '[演员甲],[演员乙]',
    });
  });
  const movieTitles = which === 'a' ? TITLES_MOVIE : TITLES_MOVIE.slice(1, 3);
  for (const [i, name] of movieTitles.entries()) {
    list.push({
      id: id++,
      name,
      typeId: 6,
      year: 2025,
      area: '内地',
      eps: 1,
      remarks: 'HD',
      time: `2026-11-20 1${i}:00:00`,
    });
  }
  if (which === 'a')
    list.push({
      id: id++,
      name: '不应被采集',
      typeId: 34,
      year: 2025,
      area: '未知',
      eps: 1,
      remarks: 'HD',
      time: '2026-11-20 10:00:00',
    });
  return list;
}

/**
 * 插了广告的 m3u8：正片是公开测试流的分片，在第 4 段和第 31 段后面
 * 用 DISCONTINUITY 插入另一个测试流的分片冒充广告（路径不同、时长不同）。
 */
export function adPlaylist(): string {
  const main = (i: number) => [
    `#EXTINF:${i === 63 ? '4.584' : '10.000'},`,
    `https://test-streams.mux.dev/x36xhzz/url_0/url_${462 + i}/193039199_mp4_h264_aac_hd_7.ts`,
  ];
  const ad = (durations: string[]) => [
    '#EXT-X-DISCONTINUITY',
    ...durations.flatMap((d, i) => [`#EXTINF:${d},`, `https://test-streams.mux.dev/pts_shift/media-utfyj9x5i_${i}.ts`]),
    '#EXT-X-DISCONTINUITY',
  ];
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-TARGETDURATION:11'];
  for (let i = 0; i < 64; i++) {
    lines.push(...main(i));
    if (i === 3) lines.push(...ad(['4.310', '4.800']));
    if (i === 30) lines.push(...ad(['4.310', '4.800', '2.400']));
  }
  lines.push('#EXT-X-ENDLIST');
  return `${lines.join('\n')}\n`;
}

function playUrl(v: MockVod, which: 'a' | 'b', brokenBaseUrl?: string, hlsBaseUrl?: string) {
  const stream = (i: number) => (which === 'a' && hlsBaseUrl ? `${hlsBaseUrl}/hls/${v.id}/${i + 1}.m3u8` : TEST_STREAM);
  const eps = Array.from({ length: v.eps }, (_, i) =>
    v.eps === 1 ? `正片$${stream(i)}` : `第${pad(i + 1)}集$${stream(i)}`,
  );
  const m3u8 = eps.join('#');
  if (which === 'a') {
    // 第二条线路是网页解析线路（非 m3u8），应被丢弃
    return { from: `${which}m3u8$$$${which}yun`, url: `${m3u8}$$$第01集$https://share.example.com/x` };
  }
  // b 源的地址故意是失效的，用来演示播放失败自动切换
  const broken = brokenBaseUrl
    ? eps.map((e) => e.replace(TEST_STREAM, `${brokenBaseUrl}/broken/${v.id}.m3u8`)).join('#')
    : m3u8;
  return { from: `${which}m3u8`, url: broken };
}

/** 生成一个模拟资源站的请求处理函数（返回 JSON） */
export function cmsHandler(
  which: 'a' | 'b',
  opts: { brokenBaseUrl?: string; hlsBaseUrl?: string; pageSize?: number; vods?: MockVod[] } = {},
) {
  // 传入 vods 时直接引用这个数组，测试里可以改集数 / 加新片模拟资源站更新
  const all = opts.vods ?? buildSource(which);
  const pageSize = opts.pageSize ?? 6;
  return (url: URL): unknown => {
    const ac = url.searchParams.get('ac');
    const pg = Number(url.searchParams.get('pg') ?? 1);
    const h = Number(url.searchParams.get('h') ?? 0);
    const ids = url.searchParams.get('ids')?.split(',').map(Number);
    const filtered = ids ? all.filter((v) => ids.includes(v.id)) : h ? all.filter((v) => v.time >= '2026-11-20') : all;
    const slice = filtered.slice((pg - 1) * pageSize, pg * pageSize);
    if (ac === 'list') {
      // 列表接口：分类 + 简要条目（健康检测用它判断接口是否正常、数据是否更新）
      return {
        code: 1,
        msg: '数据列表',
        page: pg,
        pagecount: Math.max(1, Math.ceil(filtered.length / pageSize)),
        limit: String(pageSize),
        total: filtered.length,
        class: CLASSES,
        list: slice.map((v) => ({
          vod_id: v.id,
          vod_name: v.name,
          type_id: v.typeId,
          vod_remarks: v.remarks,
          vod_time: v.time,
          vod_play_from: playUrl(v, which).from,
        })),
      };
    }
    return {
      code: 1,
      page: pg,
      pagecount: Math.max(1, Math.ceil(filtered.length / pageSize)),
      limit: String(pageSize),
      total: filtered.length,
      list: slice.map((v) => {
        const p = playUrl(v, which, opts.brokenBaseUrl, opts.hlsBaseUrl);
        return {
          vod_id: v.id,
          vod_name: v.name,
          type_id: v.typeId,
          type_name: CLASSES.find((c) => c.type_id === v.typeId)?.type_name,
          vod_pic: '',
          vod_year: String(v.year),
          vod_area: v.area,
          vod_lang: '国语',
          vod_remarks: v.remarks,
          vod_actor: v.actor ?? '',
          vod_director: '[导演]',
          vod_content: `<p>[${v.name} 的剧情简介]</p>`,
          vod_play_from: p.from,
          vod_play_url: p.url,
          vod_time: v.time,
        };
      }),
    };
  };
}
