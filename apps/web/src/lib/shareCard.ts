import type { YearReview } from '@vodhub/shared';
import { dur } from './duration.ts';

/** 分享图尺寸：4:5，适合朋友圈 / 小红书 / Instagram */
export const CARD_W = 1080;
export const CARD_H = 1350;
const PAD = 80;

function tokens() {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    bg: v('--bg', '#0b0c0e'),
    surface: v('--surface', '#14171c'),
    line: v('--line', '#272c37'),
    text: v('--text', '#f2f4f8'),
    text2: v('--text-2', '#a9b0be'),
    text3: v('--text-3', '#858d9e'),
    accent: v('--accent-text', '#b8cdf8'),
    serif: v('--serif', 'serif'),
    sans: v('--sans', 'sans-serif'),
    mono: v('--mono', 'monospace'),
  };
}

/** 超出宽度时截断加省略号 */
function fit(ctx: CanvasRenderingContext2D, text: string, max: number) {
  if (ctx.measureText(text).width <= max) return text;
  const chars = [...text];
  while (chars.length && ctx.measureText(`${chars.join('')}…`).width > max) chars.pop();
  return `${chars.join('')}…`;
}

/** 上端圆角、贴着基线的柱子 */
function bar(ctx: CanvasRenderingContext2D, x: number, base: number, w: number, h: number, r: number) {
  if (h <= 0) return;
  const rr = Math.min(r, h, w / 2);
  ctx.beginPath();
  ctx.moveTo(x, base);
  ctx.lineTo(x, base - h + rr);
  ctx.quadraticCurveTo(x, base - h, x + rr, base - h);
  ctx.lineTo(x + w - rr, base - h);
  ctx.quadraticCurveTo(x + w, base - h, x + w, base - h + rr);
  ctx.lineTo(x + w, base);
  ctx.closePath();
  ctx.fill();
}

const hours = (sec: number) => (sec >= 360_000 ? String(Math.round(sec / 3600)) : (sec / 3600).toFixed(1));

/** 把年度回顾画成一张 PNG。不含海报（跨域图片会让画布无法导出），也不含用户名 */
export async function drawYearCard(d: YearReview): Promise<Blob> {
  await document.fonts?.ready;
  const t = tokens();
  const canvas = document.createElement('canvas');
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext('2d')!;
  const inner = CARD_W - PAD * 2;

  ctx.fillStyle = t.bg;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  ctx.textBaseline = 'alphabetic';

  // 页眉
  ctx.fillStyle = t.accent;
  ctx.font = `700 30px ${t.serif}`;
  ctx.fillText('VodHub', PAD, 112);
  ctx.fillStyle = t.text3;
  ctx.font = `400 24px ${t.sans}`;
  ctx.textAlign = 'right';
  ctx.fillText('年度回顾', CARD_W - PAD, 112);
  ctx.textAlign = 'left';

  // 标题和总时长
  ctx.fillStyle = t.text;
  ctx.font = `700 64px ${t.serif}`;
  ctx.fillText(`${d.year} 年`, PAD, 222);
  ctx.fillStyle = t.text2;
  ctx.font = `400 32px ${t.sans}`;
  ctx.fillText('我一共看了', PAD, 292);

  const hero = dur(d.totals.seconds);
  ctx.fillStyle = t.accent;
  ctx.font = `600 184px ${t.serif}`;
  ctx.fillText(hero.n, PAD - 6, 470);
  const heroW = ctx.measureText(hero.n).width;
  ctx.fillStyle = t.text2;
  ctx.font = `500 44px ${t.sans}`;
  ctx.fillText(hero.unit, PAD + heroW + 14, 470);

  const days = d.totals.seconds / 86400;
  ctx.font = `400 28px ${t.sans}`;
  ctx.fillStyle = t.text2;
  ctx.fillText(
    days >= 1
      ? `相当于不吃不睡连看 ${days.toFixed(1)} 天`
      : `平均每个观看日 ${Math.round(d.totals.seconds / 60 / Math.max(1, d.totals.activeDays))} 分钟`,
    PAD,
    528,
  );

  // 四个数字
  const kpis: [string, string][] = [
    [String(d.totals.videos), '部剧'],
    [String(d.totals.episodes), '集'],
    [String(d.totals.activeDays), '天有观看'],
    [String(d.longestStreak), '天最长连续'],
  ];
  const kw = (inner - 3 * 20) / 4;
  kpis.forEach(([num, label], i) => {
    const x = PAD + i * (kw + 20);
    ctx.fillStyle = t.surface;
    ctx.beginPath();
    ctx.roundRect(x, 578, kw, 140, 16);
    ctx.fill();
    ctx.fillStyle = t.text;
    ctx.font = `600 56px ${t.mono}`;
    ctx.fillText(num, x + 24, 652);
    ctx.fillStyle = t.text3;
    ctx.font = `400 24px ${t.sans}`;
    ctx.fillText(label, x + 24, 694);
  });

  // 每月柱状图：单色，最多的一个月标出数值
  ctx.fillStyle = t.text2;
  ctx.font = `500 28px ${t.sans}`;
  ctx.fillText('每月观看时长', PAD, 790);
  const base = 1010;
  const chartH = 170;
  const gap = 18;
  const bw = (inner - 11 * gap) / 12;
  const max = Math.max(1, ...d.monthly);
  ctx.strokeStyle = t.line;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD, base + 1);
  ctx.lineTo(CARD_W - PAD, base + 1);
  ctx.stroke();
  d.monthly.forEach((sec, i) => {
    const x = PAD + i * (bw + gap);
    const h = sec > 0 ? Math.max(4, (sec / max) * chartH) : 0;
    ctx.fillStyle = t.accent;
    bar(ctx, x, base, bw, h, 8);
    ctx.fillStyle = t.text3;
    ctx.font = `400 20px ${t.sans}`;
    ctx.textAlign = 'center';
    ctx.fillText(`${i + 1}月`, x + bw / 2, base + 34);
    if (d.busiestMonth === i + 1 && sec > 0) {
      ctx.fillStyle = t.text;
      ctx.font = `600 22px ${t.mono}`;
      ctx.fillText(`${hours(sec)}h`, x + bw / 2, base - h - 12);
    }
    ctx.textAlign = 'left';
  });

  // 最常看
  ctx.fillStyle = t.text2;
  ctx.font = `500 28px ${t.sans}`;
  ctx.fillText('最常看', PAD, 1100);
  d.top.slice(0, 3).forEach((item, i) => {
    const y = 1152 + i * 50;
    ctx.fillStyle = t.text3;
    ctx.font = `500 26px ${t.mono}`;
    ctx.fillText(String(i + 1), PAD, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = t.text2;
    ctx.font = `400 26px ${t.mono}`;
    const right = `${hours(item.seconds)} 小时`;
    ctx.fillText(right, CARD_W - PAD, y);
    const rightW = ctx.measureText(right).width;
    ctx.textAlign = 'left';
    ctx.fillStyle = t.text;
    ctx.font = `500 32px ${t.sans}`;
    ctx.fillText(fit(ctx, item.video.title, inner - 48 - rightW - 24), PAD + 48, y);
  });

  // 页脚
  ctx.fillStyle = t.text3;
  ctx.font = `400 20px ${t.sans}`;
  ctx.fillText(`${d.totals.completed} 集看完 · ${d.newShows} 部新剧`, PAD, CARD_H - 40);

  return new Promise((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error('生成图片失败'))), 'image/png'));
}
