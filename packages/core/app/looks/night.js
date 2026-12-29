// "The night" (the owner's design, built for real): one sky for one moment. The sky, the moon or the
// sun, and the hills follow the time the lens is on: drag it back and the night comes back.
// paint() says where it drew the moon or the sun and the house, so a check can see that no card,
// no words and no timeline ever sit on them.
import { skyAt, daylight, bodies, mix, STOPS, TEXT_BAND } from "/app/lib/app-sky.js";

export const name = "The night";

// Fixed stars, the same every time.
const STARS = Array.from({ length: 170 }, (_, i) => [Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1, Math.abs(Math.sin(i * 78.233) * 12543.123) % 1, 0.5 + (i * 7 % 10) / 9]);
const hourOf = (t) => { const d = new Date(t); return d.getHours() + d.getMinutes() / 60; };
const ridgeY = (x, y, amp, freq, phase) => y + Math.sin(x * freq + phase) * amp + Math.sin(x * freq * 2.7 + phase * 2) * amp * 0.35 + Math.sin(x * freq * 7.1) * amp * 0.08;

function hill(g, w, h, y, amp, freq, phase, top, bottom) {
  const q = g.createLinearGradient(0, y - amp, 0, h);
  q.addColorStop(0, top); q.addColorStop(1, bottom);
  g.fillStyle = q; g.beginPath(); g.moveTo(0, h);
  for (let x = 0; x <= w + 6; x += 6) g.lineTo(x, ridgeY(x, y, amp, freq, phase));
  g.lineTo(w, h); g.closePath(); g.fill();
}

export function paint(g, w, h, { at, line, text, cards }) {
  const hour = hourOf(at), sky = skyAt(hour), day = daylight(hour), drawn = { discs: [], house: null };
  // The words keep to the sky's deep top band (TEXT_BAND, checked by the tests at every hour): the
  // gradient is stretched so the words' last line is still inside it.
  const horizon = Math.max(h * 0.55, line.top - 20);
  const span = Math.max(h, text.bottom / TEXT_BAND);
  const G = g.createLinearGradient(0, 0, 0, span);
  G.addColorStop(0, sky[0]); G.addColorStop(STOPS[1], sky[1]); G.addColorStop(1, sky[2]);
  g.fillStyle = G; g.fillRect(0, 0, w, h);

  // Stars fade with the day.
  if (day < 1) {
    g.fillStyle = "#ffffff";
    for (const [sx, sy, r] of STARS) { g.globalAlpha = (1 - day) * 0.75 * (r / 1.5) * (1 - sy * 0.6); g.beginPath(); g.arc(sx * w, sy * horizon * 0.85, r, 0, 7); g.fill(); }
    g.globalAlpha = 1;
  }

  // The moon and the sun cross the open sky: right of the words, below the cards, above the hills.
  // Where a window is too small to have such a place, they are left out rather than hidden behind something.
  const { sun, moon } = bodies(hour);
  const R = 34, gap = 22;
  const below = cards && cards.bottom > cards.top ? cards.bottom : text.top;
  const x0 = Math.max(text.right + R + gap, w * 0.42), x1 = w - R - gap;
  const yTop = Math.max(below, 0) + R + gap, yBottom = horizon - R - 12;
  const room = x1 > x0 && yBottom > yTop;
  const place = (b) => [x0 + (x1 - x0) * b.x, yBottom - (yBottom - yTop) * b.up];
  const glowRoom = (x, y) => Math.max(R + 6, Math.min(240, Math.hypot(Math.max(0, x - text.right), Math.max(0, y - text.bottom)) - 12));
  if (room && moon.shown) {
    const [mx, my] = place(moon), a = Math.min(1, moon.up * 3 + 0.15) * (1 - day * 0.8), r = glowRoom(mx, my);
    const halo = g.createRadialGradient(mx, my, R, mx, my, r);
    halo.addColorStop(0, "#fff3d644"); halo.addColorStop(1, "#fff3d600");
    g.globalAlpha = a; g.fillStyle = halo; g.fillRect(mx - r, my - r, 2 * r, 2 * r);
    g.fillStyle = "#fff3d6"; g.beginPath(); g.arc(mx, my, R, 0, 7); g.fill(); g.globalAlpha = 1;
    drawn.discs.push({ kind: "moon", x: mx, y: my, r: R });
  }
  if (room && sun.shown) {
    const [sx, sy] = place(sun), warm = 1 - sun.up, r = glowRoom(sx, sy);
    const glow = g.createRadialGradient(sx, sy, 8, sx, sy, r);
    glow.addColorStop(0, "#fff6dcff"); glow.addColorStop(0.18, mix("#ffe6a8", "#ffb77a", warm) + "cc"); glow.addColorStop(1, "#ffdf9e00");
    g.fillStyle = glow; g.fillRect(sx - r, sy - r, 2 * r, 2 * r);
    drawn.discs.push({ kind: "sun", x: sx, y: sy, r: 26 });
  }

  // Three hills. The front one stays dark at every hour: the timeline's labels sit on it.
  hill(g, w, h, horizon - 30, 46, 0.0052, 0.7, mix("#262c70", "#7d9fcb", day), mix("#262c70", "#9bb9dc", day));
  const mid = horizon + 30;
  hill(g, w, h, mid, 38, 0.0068, 3, mix("#1a1f58", "#4f7f99", day), mix("#151a4e", "#46788d", day));

  // A house on the middle hill, its window lit through the night; never down on the timeline.
  const hw = 56, hh = 38, hx = Math.round(w - Math.max(150, w * 0.17));
  const ground = Math.min(ridgeY(hx + 4, mid, 38, 0.0068, 3), ridgeY(hx + hw - 4, mid, 38, 0.0068, 3)) + 6;
  if (ground <= line.top - 14 && ground - hh - 24 > 0) {
    const hy = ground - hh;
    g.fillStyle = mix("#0d1240", "#2b5a66", day);
    g.fillRect(hx, hy, hw, hh); g.beginPath(); g.moveTo(hx - 10, hy + 2); g.lineTo(hx + hw / 2, hy - 24); g.lineTo(hx + hw + 10, hy + 2); g.fill();
    g.fillStyle = "#ffcf6b"; g.globalAlpha = day > 0.6 ? 0.25 : 1; g.shadowColor = "#ffcf6b"; g.shadowBlur = 22; g.fillRect(hx + 22, hy + 12, 12, 12); g.shadowBlur = 0; g.globalAlpha = 1;
    drawn.house = { x: hx - 10, y: hy - 24, w: hw + 20, h: hh + 24 };
  }

  const front = Math.max(horizon + 70, line.top - 26);
  hill(g, w, h, front, 22, 0.0046, 5.2, mix("#0c1136", "#24544d", day), mix("#080c28", "#1b423d", day));
  g.fillStyle = mix("#080c28", "#163632", day); g.fillRect(0, line.bottom, w, h - line.bottom);
  return drawn;
}
