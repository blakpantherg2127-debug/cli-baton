// Draws the app's icon (D-331): a deep night square with a warm baton, the same shapes the app draws
// for its tray icon. Writes an .ico with PNG images from 16 to 256 pixels. No dependency: shapes are
// drawn by testing each pixel at 4x4 points, and the PNGs are written with zlib.
// node windows/make-icon.mjs <out.ico>
// node windows/make-icon.mjs --iconset <dir>   the same icon for a Mac (D-383): the PNGs iconutil makes an
//   .icns from, with the margin macOS icons keep around the square.
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const SIZES = [16, 20, 24, 32, 40, 48, 64, 256];
const lerp = (a, b, t) => a + (b - a) * t;

/** The colour at a point (u, v from 0 to 1) or null where nothing is drawn. */
function shade(u, v) {
  const r = 0.24, inset = 0.5 / 256;
  const qx = Math.max(Math.abs(u - 0.5) - (0.5 - r - inset), 0), qy = Math.max(Math.abs(v - 0.5) - (0.5 - r - inset), 0);
  if (Math.hypot(qx, qy) > r) return null;
  let c = [lerp(20, 60, v), lerp(28, 75, v), lerp(76, 160, v)];
  // A crescent moon, for the night the agents work through.
  if (Math.hypot(u - 0.71, v - 0.29) < 0.115) c = [255, 190, 130];
  if (Math.hypot(u - 0.66, v - 0.25) < 0.1) c = [lerp(20, 60, v), lerp(28, 75, v), lerp(76, 160, v)];
  // The baton: a round-capped stroke from (0.28, 0.72) to (0.66, 0.34).
  const ax = 0.27, ay = 0.73, bx = 0.55, by = 0.45, dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((u - ax) * dx + (v - ay) * dy) / (dx * dx + dy * dy)));
  if (Math.hypot(u - (ax + t * dx), v - (ay + t * dy)) < 0.07) c = [255, 246, 228];
  return c;
}

function image(size, margin = 0) {
  const px = Buffer.alloc(size * size * 4), n = 4;
  const at = (t) => (t - margin) / (1 - 2 * margin);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < n; sy++) for (let sx = 0; sx < n; sx++) {
      const u = at((x + (sx + 0.5) / n) / size), v = at((y + (sy + 0.5) / n) / size);
      const c = u < 0 || u > 1 || v < 0 || v > 1 ? null : shade(u, v);
      if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
    }
    const k = (y * size + x) * 4;
    if (a) { px[k] = r / a; px[k + 1] = g / a; px[k + 2] = b / a; }
    px[k + 3] = Math.round((a / (n * n)) * 255);
  }
  return px;
}

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

export function icon() {
  const pngs = SIZES.map((s) => png(s, image(s)));
  const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(SIZES.length, 4);
  let offset = 6 + 16 * SIZES.length;
  const dir = SIZES.map((s, i) => {
    const e = Buffer.alloc(16);
    e[0] = s >= 256 ? 0 : s; e[1] = s >= 256 ? 0 : s; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
    e.writeUInt32LE(pngs[i].length, 8); e.writeUInt32LE(offset, 12); offset += pngs[i].length;
    return e;
  });
  return Buffer.concat([head, ...dir, ...pngs]);
}

/** A Mac's icon set: each size and its @2x, the square at 100/1024 from each edge, as Apple's icon grid has it. */
export function iconset(dir) {
  mkdirSync(dir, { recursive: true });
  for (const s of [16, 32, 128, 256, 512]) for (const k of [1, 2]) writeFileSync(join(dir, `icon_${s}x${s}${k === 2 ? "@2x" : ""}.png`), png(s * k, image(s * k, 100 / 1024)));
}

if (process.argv[2] === "--iconset") { iconset(process.argv[3]); console.log(`icon set: ${process.argv[3]}`); }
else if (process.argv[2]) { writeFileSync(process.argv[2], icon()); console.log(`icon: ${process.argv[2]}`); }
