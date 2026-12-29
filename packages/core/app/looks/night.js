// "The night" (the owner's design, built for real): one sky for one moment. The sky, the moon or
// the sun, and the hills follow the time the lens is on: drag it back and the night comes back.
import { skyAt, daylight, bodies, mix, STOPS, TEXT_BAND } from "/app/lib/app-sky.js";

export const name = "The night";

// Fixed stars, the same every time.
const STARS = Array.from({ length: 170 }, (_, i) => [Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1, Math.abs(Math.sin(i * 78.233) * 12543.123) % 1, 0.5 + (i * 7 % 10) / 9]);
const hourOf = (t) => { const d = new Date(t); return d.getHours() + d.getMinutes() / 60; };

function hill(g, w, h, y, amp, freq, phase, top, bottom) {
  const q = g.createLinearGradient(0, y - amp, 0, h);
  q.addColorStop(0, top); q.addColorStop(1, bottom);
  g.fillStyle = q; g.beginPath(); g.moveTo(0, h);
  for (let x = 0; x <= w + 6; x += 6) g.lineTo(x, y + Math.sin(x * freq + phase) * amp + Math.sin(x * freq * 2.7 + phase * 2) * amp * 0.35 + Math.sin(x * freq * 7.1) * amp * 0.08);
  g.lineTo(w, h); g.closePath(); g.fill();
}

export function paint(g, w, h, { at, line, text }) {
  const hour = hourOf(at), sky = skyAt(hour), day = daylight(hour);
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
  // The moon and the sun cross the part of the sky right of the words, so their light never lands behind them.
  const { sun, moon } = bodies(hour);
  const left = Math.min(w - 120, text.right + 200), room = Math.max(0, w - 90 - left);
  const place = (b) => [left + room * b.x, horizon - (horizon - Math.max(text.top, 60)) * 0.8 * b.up];
  if (moon.shown) {
    const [mx, my] = place(moon), a = Math.min(1, moon.up * 3) * (1 - day * 0.8);
    const r = Math.max(40, Math.min(190, mx - text.right - 20));
    const halo = g.createRadialGradient(mx, my, 30, mx, my, r);
    halo.addColorStop(0, "#fff3d644"); halo.addColorStop(1, "#fff3d600");
    g.globalAlpha = a; g.fillStyle = halo; g.fillRect(mx - r, my - r, 2 * r, 2 * r);
    g.fillStyle = "#fff3d6"; g.beginPath(); g.arc(mx, my, 34, 0, 7); g.fill(); g.globalAlpha = 1;
  }
  if (sun.shown) {
    const [sx, sy] = place(sun), warm = 1 - sun.up;
    const r = Math.max(40, Math.min(240, sx - text.right - 20));
    const glow = g.createRadialGradient(sx, sy, 8, sx, sy, r);
    glow.addColorStop(0, "#fff6dcff"); glow.addColorStop(0.18, mix("#ffe6a8", "#ffb77a", warm) + "cc"); glow.addColorStop(1, "#ffdf9e00");
    g.fillStyle = glow; g.fillRect(sx - r, sy - r, 2 * r, 2 * r);
  }

  // Three hills. The front one stays dark at every hour: the timeline's labels sit on it.
  hill(g, w, h, horizon - 30, 46, 0.0052, 0.7, mix("#262c70", "#7d9fcb", day), mix("#262c70", "#9bb9dc", day));
  hill(g, w, h, horizon + 30, 38, 0.0068, 3, mix("#1a1f58", "#4f7f99", day), mix("#151a4e", "#46788d", day));
  const front = Math.max(horizon + 70, line.top - 26);
  hill(g, w, h, front, 22, 0.0046, 5.2, mix("#0c1136", "#24544d", day), mix("#080c28", "#1b423d", day));
  g.fillStyle = mix("#080c28", "#163632", day); g.fillRect(0, line.bottom, w, h - line.bottom);

  // A house on the far right, its window lit through the night.
  const hx = w - Math.max(80, w * 0.16), hy = front + 18;
  g.fillStyle = mix("#080b26", "#173a35", day);
  g.fillRect(hx, hy, 56, 38); g.beginPath(); g.moveTo(hx - 10, hy + 2); g.lineTo(hx + 28, hy - 24); g.lineTo(hx + 66, hy + 2); g.fill();
  g.fillStyle = "#ffcf6b"; g.globalAlpha = day > 0.6 ? 0.25 : 1; g.shadowColor = "#ffcf6b"; g.shadowBlur = 22; g.fillRect(hx + 22, hy + 10, 12, 12); g.shadowBlur = 0; g.globalAlpha = 1;
}
