// 生成 PWA 图标：深石墨圆角方块上一个银幕蓝白色播放三角（备用脚本）。纯 Node 实现，不依赖图像库。
// 用法：node scripts/gen-icons.mjs（输出到 public/icons/）
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
mkdirSync(out, { recursive: true });

const BG = [0x0b, 0x0c, 0x0e];
const RING = [0x27, 0x2c, 0x37];
const ACCENT = [0xb8, 0xcd, 0xf8];

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const inRoundRect = (x, y, s, r) => {
  const cx = Math.min(Math.max(x, r), s - r);
  const cy = Math.min(Math.max(y, r), s - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};

/** 指向右的三角形，重心在 (cx, cy)，高 h */
const inTriangle = (x, y, cx, cy, h) => {
  const w = h * 0.9;
  const left = cx - w / 3;
  const right = cx + (2 * w) / 3;
  if (x < left || x > right) return false;
  const half = (h / 2) * ((right - x) / w);
  return Math.abs(y - cy) <= half;
};

/**
 * @param size 像素
 * @param maskable 可裁切图标：背景铺满，图形缩到中间 60% 的安全区
 */
function draw(size, maskable) {
  const SS = 4; // 每像素 4×4 超采样，抗锯齿
  const buf = Buffer.alloc(size * size * 4);
  const s = size;
  const radius = maskable ? 0 : s * 0.22;
  const ring = maskable ? 0 : Math.max(1, s * 0.012);
  const glyph = maskable ? s * 0.34 : s * 0.42;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      let r = 0,
        g = 0,
        b = 0,
        a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          if (!maskable && !inRoundRect(px, py, s, radius)) continue;
          let c = BG;
          if (ring && !inRoundRect(px - ring, py - ring, s - 2 * ring, Math.max(0, radius - ring))) c = RING;
          if (inTriangle(px, py, s * 0.52 - (glyph * 0.9) / 6, s * 0.5, glyph)) c = ACCENT;
          r += c[0];
          g += c[1];
          b += c[2];
          a += 255;
        }
      }
      const n = SS * SS;
      const covered = a / 255;
      const i = (y * s + x) * 4;
      buf[i] = covered ? Math.round(r / covered) : 0;
      buf[i + 1] = covered ? Math.round(g / covered) : 0;
      buf[i + 2] = covered ? Math.round(b / covered) : 0;
      buf[i + 3] = Math.round(a / n);
    }
  }
  return png(s, buf);
}

const files = {
  'icon-192.png': draw(192, false),
  'icon-512.png': draw(512, false),
  'maskable-192.png': draw(192, true),
  'maskable-512.png': draw(512, true),
  'apple-touch-icon.png': draw(180, true), // iOS 自己加圆角，不能有透明区域
  'favicon-32.png': draw(32, false),
};
for (const [name, data] of Object.entries(files)) {
  writeFileSync(join(out, name), data);
  console.log(`${name}  ${data.length} B`);
}
