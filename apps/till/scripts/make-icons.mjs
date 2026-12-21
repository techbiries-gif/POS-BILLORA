/* global Buffer, URL */
// Writes public/icons/icon-{192,512}.png and icon-maskable-512.png (no dependencies: zlib only).
// Mirrors public/icons/icon.svg: green rounded square, white receipt with three text lines.
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const GREEN = [0x11, 0x70, 0x5a];
const WHITE = [255, 255, 255];

const TABLE = [];
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  TABLE[n] = c >>> 0;
}
function crc32(buf) {
  let crc = 0xffffffff;
  for (const b of buf) crc = TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** Colour at (x,y) on the 512-unit design grid; null = transparent. */
function pixel(x, y, maskable) {
  // maskable: full-bleed green, receipt shrunk into the central safe zone
  const s = maskable ? 0.72 : 1;
  const ux = (x - 256) / s + 256;
  const uy = (y - 256) / s + 256;
  if (!maskable) {
    const r = 96;
    const cx = Math.min(Math.max(x, r), 512 - r);
    const cy = Math.min(Math.max(y, r), 512 - r);
    if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) return null;
  }
  if (!(ux >= 152 && ux <= 360 && uy >= 96 && uy <= 416)) return GREEN;
  const line = (y0, x1) => uy >= y0 && uy <= y0 + 16 && ux >= 192 && ux <= x1;
  if (line(164, 320) || line(212, 320) || line(260, 272)) return GREEN;
  if (uy > 392) {
    const phase = ((ux - 152) % 69.33) / 69.33;
    if (uy > 392 + 24 * Math.abs(phase * 2 - 1)) return GREEN;
  }
  return WHITE;
}

function png(size, maskable) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  const ss = 2; // 2x2 supersampling for smooth edges
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0,
        g = 0,
        b = 0,
        hits = 0;
      for (let sy = 0; sy < ss; sy++)
        for (let sx = 0; sx < ss; sx++) {
          const c = pixel(
            ((px + (sx + 0.5) / ss) * 512) / size,
            ((py + (sy + 0.5) / ss) * 512) / size,
            maskable,
          );
          if (c) {
            r += c[0];
            g += c[1];
            b += c[2];
            hits++;
          }
        }
      const o = py * stride + 1 + px * 4;
      raw[o] = hits ? Math.round(r / hits) : 0;
      raw[o + 1] = hits ? Math.round(g / hits) : 0;
      raw[o + 2] = hits ? Math.round(b / hits) : 0;
      raw[o + 3] = Math.round((hits * 255) / (ss * ss));
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const out = new URL('../public/icons/', import.meta.url);
writeFileSync(new URL('icon-192.png', out), png(192, false));
writeFileSync(new URL('icon-512.png', out), png(512, false));
writeFileSync(new URL('icon-maskable-512.png', out), png(512, true));
