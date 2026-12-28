// A small QR code maker (D-300), for one thing: a phone opens the dashboard by pointing its camera at
// the screen, instead of someone typing an address and a code. Only what that needs: bytes, error
// correction level L, versions 1 to 5 (106 characters). Longer text gives null, and the caller shows
// the address in words as before.

const DATA = [0, 19, 34, 55, 80, 108], EC = [0, 7, 10, 15, 20, 26]; // codewords per version, one block each

// Arithmetic in GF(256) with the QR polynomial 0x11d.
const EXP = [], LOG = [];
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x = x << 1 ^ (x & 128 ? 0x11d : 0); }
const mul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

/** The `n` Reed-Solomon check bytes for `data`. */
function checkBytes(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) gen = [...gen, 0].map((c, k) => c ^ (k ? mul(gen[k - 1], EXP[i]) : 0));
  const rest = [...data, ...Array(n).fill(0)];
  for (let i = 0; i < data.length; i++) { const f = rest[i]; if (f) gen.forEach((g, k) => { rest[i + k] ^= mul(g, f); }); }
  return rest.slice(data.length);
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
  (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0, (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0
];

/** How hard a grid is to read, by the standard's four rules; the mask with the lowest number is used. */
function penalty(g) {
  const n = g.length, lines = [...g, ...g.map((_, x) => g.map((row) => row[x]))];
  let p = 0, dark = 0;
  for (const line of lines) {
    const s = line.map((d) => (d ? "1" : "0")).join("");
    for (const run of s.match(/0{5,}|1{5,}/g) ?? []) p += run.length - 2;
    for (let i = 0; i + 11 <= n; i++) if (["10111010000", "00001011101"].includes(s.slice(i, i + 11))) p += 40;
  }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (g[y][x]) dark++;
    if (x && y && g[y][x] === g[y - 1][x] && g[y][x] === g[y][x - 1] && g[y][x] === g[y - 1][x - 1]) p += 3;
  }
  return p + Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
}

/** The QR code for `text` as rows of booleans (true is dark), without the white edge; null when it is too long. */
export function qrGrid(text) {
  const bytes = [...Buffer.from(String(text), "utf8")];
  const v = DATA.findIndex((d) => d >= bytes.length + 2);
  if (v < 1) return null;
  // The content: "bytes" (0100), the length, the bytes, an end mark, then filler.
  const bits = ["0100", ...[bytes.length, ...bytes].map((b) => b.toString(2).padStart(8, "0")), "0000"].join("");
  const data = bits.match(/.{8}/g).map((b) => parseInt(b, 2));
  for (let f = 0xec; data.length < DATA[v]; f ^= 0xec ^ 0x11) data.push(f);
  const stream = [...data, ...checkBytes(data, EC[v])].map((b) => b.toString(2).padStart(8, "0")).join("");

  const n = 17 + 4 * v, grid = Array.from({ length: n }, () => Array(n).fill(null));
  const set = (x, y, dark) => { if (x >= 0 && y >= 0 && x < n && y < n) grid[y][x] = Boolean(dark); };
  // The three corner squares with their white edge, the small one, and the two dotted lines.
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const r = Math.max(Math.abs(dx), Math.abs(dy)); set(cx + dx, cy + dy, r !== 2 && r !== 4); }
  if (v > 1) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(n - 7 + dx, n - 7 + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  for (let i = 8; i < n - 8; i++) { set(i, 6, i % 2 === 0); set(6, i, i % 2 === 0); }
  /** Which mask is used, written twice, and the one square that is always dark. */
  const format = (mask) => {
    const d = 8 | mask; // level L is 01, then the mask
    let r = d;
    for (let i = 0; i < 10; i++) r = r << 1 ^ (r >> 9 ? 0x537 : 0);
    const f = (d << 10 | r) ^ 0x5412, bit = (i) => f >> i & 1;
    for (let i = 0; i < 15; i++) {
      if (i < 8) { set(8, i < 6 ? i : i + 1, bit(i)); set(n - 1 - i, 8, bit(i)); }
      else { set(i === 8 ? 7 : 14 - i, 8, bit(i)); set(8, n - 15 + i, bit(i)); }
    }
    set(8, n - 8, true);
  };
  format(0);
  // The content fills what is left, two columns at a time, up and down from the right.
  const free = [];
  for (let right = n - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let i = 0; i < n; i++) for (const x of [right, right - 1]) { const y = up ? n - 1 - i : i; if (grid[y][x] === null) free.push([x, y]); }
  }
  let best = null;
  MASKS.forEach((mask, m) => {
    format(m);
    free.forEach(([x, y], i) => set(x, y, (stream[i] === "1") !== mask(x, y)));
    const p = penalty(grid);
    if (!best || p < best.p) best = { p, grid: grid.map((row) => [...row]) };
  });
  return best.grid;
}

const EDGE = 4; // the white edge a camera needs, in squares

/** The code for a terminal: black on white whatever its colours are, two rows to a line. Null when too long. */
export function qrText(text) {
  const g = qrGrid(text);
  if (!g) return null;
  const at = (x, y) => Boolean(g[y - EDGE]?.[x - EDGE]), n = g.length + 2 * EDGE, out = [];
  for (let y = 0; y < n; y += 2) {
    let line = "";
    for (let x = 0; x < n; x++) line += at(x, y) ? (at(x, y + 1) ? "█" : "▀") : at(x, y + 1) ? "▄" : " ";
    out.push(`\x1b[38;5;16;48;5;231m${line}\x1b[0m`);
  }
  return out.join("\n");
}

/** The code as an SVG picture for the page. Null when too long. */
export function qrSvg(text) {
  const g = qrGrid(text);
  if (!g) return null;
  const n = g.length + 2 * EDGE;
  const path = g.flatMap((row, y) => row.map((d, x) => (d ? `M${x + EDGE} ${y + EDGE}h1v1h-1z` : ""))).join("");
  return `<svg class="qr" viewBox="0 0 ${n} ${n}" role="img" aria-label="QR code to open this page on your phone" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${n}v${n}H0z"/><path fill="#000" d="${path}"/></svg>`;
}
