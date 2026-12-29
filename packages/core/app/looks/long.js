// "The long sky": the sky is the timeline. From left to right it is the sky of each moment the line
// covers, so a night's work shows as a night, a two-day job as two nights, and a twenty-minute job
// at noon as twenty minutes of noon. The sun's path is drawn across it. Dragging the lens moves only
// the glass: the scene stays as it is, so it is painted again only when the data or the size change.
import { skyAt, colourAt, daylight, mix, TEXT_BAND } from "/app/lib/app-sky.js";

export const name = "The long sky";

const STARS = Array.from({ length: 220 }, (_, i) => [Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1, Math.abs(Math.sin(i * 78.233) * 12543.123) % 1, 0.45 + (i * 7 % 10) / 10]);
const hourOf = (t) => { const d = new Date(t); return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600; };
/** How high the sun is: 1 at 13:00, 0 at 6:00 and 20:00, below 0 at night. */
const sunUp = (hour) => Math.sin(Math.PI * (hour - 6) / 14);
const moonUp = (hour) => { const n = hour >= 19 ? hour - 19 : hour + 5; return n <= 12 ? Math.sin(Math.PI * n / 12) : -1; };

let cache = { key: "", image: null };

export function paint(g, w, h, { view, line, text }) {
  const tl = view.timeline;
  const key = [w, h, Math.round(line.left), Math.round(line.right), Math.round(line.top), Math.round(text.bottom), Math.round(text.right), tl.from, tl.to, Math.floor(view.now / 60000)].join("|");
  if (key === cache.key && cache.image) { g.putImageData(cache.image, 0, 0); return; }

  const width = Math.max(1, line.right - line.left);
  const timeAt = (x) => tl.from + ((x - line.left) / width) * (tl.to - tl.from);
  const xAt = (t) => line.left + ((t - tl.from) / Math.max(1, tl.to - tl.from)) * width;
  const span = Math.max(h, text.bottom / TEXT_BAND); // the words stay in the deep top band
  const horizon = Math.max(h * 0.5, line.top - 70);

  // The sky, column by column, at low resolution, then smoothed up: a few thousand pixels, once.
  const cols = 180, rows = 96, buf = new OffscreenCanvas(cols, rows), bg = buf.getContext("2d"), img = bg.createImageData(cols, rows);
  for (let c = 0; c < cols; c++) {
    const stops = skyAt(hourOf(timeAt((c + 0.5) / cols * w)));
    for (let r = 0; r < rows; r++) {
      const v = colourAt(stops, Math.min(1, ((r + 0.5) / rows) * h / span)), k = (r * cols + c) * 4;
      img.data[k] = parseInt(v.slice(1, 3), 16); img.data[k + 1] = parseInt(v.slice(3, 5), 16); img.data[k + 2] = parseInt(v.slice(5, 7), 16); img.data[k + 3] = 255;
    }
  }
  bg.putImageData(img, 0, 0);
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
  g.drawImage(buf, 0, 0, w, h);

  // Stars where it is night, fading where the day comes.
  g.fillStyle = "#ffffff";
  for (const [sx, sy, r] of STARS) {
    const x = sx * w, y = sy * horizon * 0.9, dark = 1 - daylight(hourOf(timeAt(x)));
    if (dark <= 0) continue;
    g.globalAlpha = dark * 0.7 * r * (1 - sy * 0.5); g.beginPath(); g.arc(x, y, r * 1.3, 0, 7); g.fill();
  }
  g.globalAlpha = 1;

  // The sun's and the moon's paths across the line's time, and where each is now.
  const top = Math.max(text.bottom + 50, h * 0.2), amp = Math.max(30, horizon - top);
  const path = (up, colour) => {
    g.strokeStyle = colour; g.lineWidth = 2; g.setLineDash([2, 7]); g.lineCap = "round"; g.beginPath();
    let drawing = false;
    for (let x = Math.max(0, text.right + 24); x <= w; x += 4) {
      const e = up(hourOf(timeAt(x)));
      if (e > 0) { const y = horizon - e * amp; if (drawing) g.lineTo(x, y); else { g.moveTo(x, y); drawing = true; } } else drawing = false;
    }
    g.stroke(); g.setLineDash([]);
  };
  path(sunUp, "#ffe9b099"); path(moonUp, "#ffffff55");
  const nx = xAt(view.now), nowHour = hourOf(view.now), room = (x, y) => Math.max(24, Math.min(220, Math.hypot(Math.max(0, x - text.right), Math.max(0, y - text.bottom)) - 16));
  if (sunUp(nowHour) > 0 && nx > text.right) {
    const y = horizon - sunUp(nowHour) * amp, r = room(nx, y), q = g.createRadialGradient(nx, y, 6, nx, y, r);
    q.addColorStop(0, "#fff6dc"); q.addColorStop(0.16, "#ffe2a0cc"); q.addColorStop(1, "#ffdf9e00");
    g.fillStyle = q; g.fillRect(nx - r, y - r, 2 * r, 2 * r);
  } else if (moonUp(nowHour) > 0 && nx > text.right) {
    const y = horizon - moonUp(nowHour) * amp, r = room(nx, y), q = g.createRadialGradient(nx, y, 22, nx, y, r);
    q.addColorStop(0, "#fff3d640"); q.addColorStop(1, "#fff3d600");
    g.fillStyle = q; g.fillRect(nx - r, y - r, 2 * r, 2 * r);
    g.fillStyle = "#fff3d6"; g.beginPath(); g.arc(nx, y, 22, 0, 7); g.fill();
  }

  // Hills, lit as the day was at each point, then a calm dark ground for the line and its labels.
  const lit = (from, to) => { const q = g.createLinearGradient(0, 0, w, 0); for (let i = 0; i <= 20; i++) q.addColorStop(i / 20, mix(from, to, daylight(hourOf(timeAt(i / 20 * w))))); return q; };
  const ridge = (y, amp2, f, p, fill) => { g.fillStyle = fill; g.beginPath(); g.moveTo(0, h); for (let x = 0; x <= w + 6; x += 6) g.lineTo(x, y + Math.sin(x * f + p) * amp2 + Math.sin(x * f * 2.6 + p * 2) * amp2 * 0.3); g.lineTo(w, h); g.closePath(); g.fill(); };
  ridge(horizon, 34, 0.0049, 1.1, lit("#1f2766", "#6f93c4"));
  ridge(horizon + 34, 26, 0.0071, 4, lit("#141a52", "#3f6f84"));
  g.fillStyle = lit("#080c28", "#12302c");
  g.beginPath(); g.moveTo(0, h);
  for (let x = 0; x <= w + 6; x += 6) g.lineTo(x, line.top - 22 + Math.sin(x * 0.004 + 2) * 6);
  g.lineTo(w, h); g.closePath(); g.fill();

  cache = { key, image: g.getImageData(0, 0, g.canvas.width, g.canvas.height) };
}
