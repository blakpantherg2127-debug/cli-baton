// Reaching the dashboard from another device (D-186): opt-in only, with `dashboard --lan` or
// `dashboard --tailscale`. A new device pairs once with a 6-digit code shown on this machine, and
// gets a device cookie. The local token keeps working as before. Everything here is about who may
// read the page and press its buttons; nothing changes when neither option is used.
import { networkInterfaces } from "node:os";
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { isIP } from "node:net";

export const CODE_MS = 10 * 60000;            // a pairing code lasts 10 minutes
export const DEVICE_MS = 30 * 86400000;       // a paired device lasts 30 days
export const MAX_FAILS = 5;                   // wrong codes allowed in a window...
export const FAIL_WINDOW_MS = 10 * 60000;     // ...of 10 minutes,
export const LOCK_MS = 10 * 60000;            // then pairing is locked for 10 minutes
export const COOKIE = "clibaton_device";

/** Whether an address is private: RFC 1918 IPv4 (10/8, 172.16/12, 192.168/16) or an IPv6 unique local address (fc00::/7). */
export function isPrivateAddress(addr) {
  const a = String(addr ?? "").replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  if (isIP(a) === 4) {
    const [p, q] = a.split(".").map(Number);
    return p === 10 || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168);
  }
  if (isIP(a) === 6) return /^f[cd][0-9a-f]{0,2}:/i.test(a);
  return false;
}

/** This machine's private LAN addresses (never loopback, link-local, public or a wildcard). */
export function privateAddresses(ifaces = networkInterfaces()) {
  const all = Object.entries(ifaces ?? {}).flatMap(([name, list]) => (list ?? []).filter((i) => !i.internal && isPrivateAddress(i.address)).map((i) => ({ address: i.address, inside: VIRTUAL.test(name) || VIRTUAL_MAC.test(i.mac ?? "") })));
  // The ones a phone on the same Wi-Fi can reach: not the networks inside this computer (virtual
  // machines, containers, a VPN), and the plain IPv4 address when there is one (D-299).
  const real = all.filter((x) => !x.inside), some = real.length ? real : all, v4 = some.filter((x) => isIP(x.address) === 4);
  return [...new Set((v4.length ? v4 : some).map((x) => x.address))];
}
const VIRTUAL = /^(?:vEthernet|VirtualBox|VMware|vboxnet|vmnet|virbr|docker|br-|veth|lxc|lxd|podman|utun|tun\d|tap\d|wg\d|zt|ham\d|bridge\d)|tailscale|zerotier|hyper-v|host-only|\bWSL\b/i;
// VirtualBox's host network can be called "Ethernet 3" on Windows; its hardware address tells.
const VIRTUAL_MAC = /^(?:0a:00:27|08:00:27|00:50:56|00:0c:29|00:05:69|00:15:5d|02:42)/i;

const sha256 = (s) => createHash("sha256").update(String(s)).digest();
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b);

/** The cookie a request carries under `name`, or null. */
export function readCookie(header, name = COOKIE) {
  for (const part of String(header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** The Set-Cookie value for a device: HttpOnly, SameSite=Strict, Secure on https, 30 days. */
export function deviceCookie(value, { secure, maxAgeMs = DEVICE_MS } = {}) {
  return `${COOKIE}=${value}; Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;
}

/**
 * Pairing codes, paired devices and the pairing rate limit. Devices are kept in
 * `<dir>/dashboard-devices.json` with only a hash of their secret; the code lives in memory.
 */
export class DevicePairing {
  constructor({ dir, now = () => Date.now() }) {
    this.dir = dir;
    this.now = now;
    this.code = null;     // { hash, expiresAt }
    this.fails = [];      // times of wrong codes
    this.lockedUntil = 0;
  }

  get file() { return this.dir ? join(this.dir, "dashboard-devices.json") : null; }

  load() {
    try { return (JSON.parse(readFileSync(this.file, "utf8")).devices ?? []).filter((d) => d && d.expiresAt > this.now()); } catch { return []; }
  }

  save(devices) {
    if (!this.file) return;
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.file, JSON.stringify({ devices }, null, 2), { mode: 0o600 });
    try { chmodSync(this.file, 0o600); } catch { /* Windows: the folder's own permissions apply */ }
  }

  /** A new one-time code, replacing any earlier one: { code, expiresAt }. */
  newCode() {
    const code = String(randomInt(0, 1000000)).padStart(6, "0");
    this.code = { hash: sha256(code), expiresAt: this.now() + CODE_MS };
    return { code, expiresAt: this.code.expiresAt };
  }

  /** Whether pairing is locked after too many wrong codes, and until when. */
  locked() { return this.lockedUntil > this.now() ? this.lockedUntil : 0; }

  /**
   * Pairs a device with `code`. Returns { ok: true, cookieValue, device } or { ok: false, status, reason }.
   * A right code is used up; five wrong ones in ten minutes lock pairing for ten minutes.
   */
  pair(code, { name } = {}) {
    const now = this.now();
    if (this.locked()) return { ok: false, status: 429, reason: "too many wrong codes; pairing is locked for a few minutes", retryAt: this.lockedUntil };
    const given = String(code ?? "").trim();
    const right = this.code && this.code.expiresAt > now && /^\d{6}$/.test(given) && same(sha256(given), this.code.hash);
    if (!right) {
      this.fails = [...this.fails.filter((t) => now - t < FAIL_WINDOW_MS), now];
      if (this.fails.length >= MAX_FAILS) { this.lockedUntil = now + LOCK_MS; this.fails = []; this.code = null; }
      const expired = this.code && this.code.expiresAt <= now;
      return { ok: false, status: 403, reason: expired ? "that code has expired; get a new one on the computer" : "wrong or expired code" };
    }
    this.code = null; // one use only
    const id = randomBytes(8).toString("hex"), secret = randomBytes(32).toString("base64url");
    const device = { id, name: String(name ?? "").replace(/[^\w .,()'-]/g, "").trim().slice(0, 40) || "device", hash: sha256(secret).toString("hex"), createdAt: now, lastSeenAt: now, expiresAt: now + DEVICE_MS };
    this.save([...this.load(), device]);
    return { ok: true, cookieValue: `${id}.${secret}`, device: publicDevice(device) };
  }

  /** The paired device a cookie value belongs to, or null. Notes when it was last seen (at most every 5 minutes). */
  verify(value) {
    const m = /^([0-9a-f]{16})\.([\w-]{20,100})$/.exec(String(value ?? ""));
    if (!m) return null;
    const devices = this.load();
    const d = devices.find((x) => x.id === m[1]);
    if (!d || !same(sha256(m[2]), Buffer.from(String(d.hash), "hex"))) return null;
    if (this.now() - (d.lastSeenAt ?? 0) > 5 * 60000) { d.lastSeenAt = this.now(); this.save(devices); }
    return publicDevice(d);
  }

  list() { return this.load().map(publicDevice); }

  /** Removes a paired device. Returns whether it was there. */
  revoke(id) {
    const devices = this.load();
    const left = devices.filter((d) => d.id !== String(id));
    if (left.length === devices.length) return false;
    this.save(left);
    return true;
  }
}

/**
 * The link a phone's camera opens: the page's address with the pairing code after the #, the part a
 * browser never sends. The https address when there is one. Null without an address.
 */
export function pairLink(urls, code) {
  const u = (urls ?? []).find((x) => String(x).startsWith("https:")) ?? urls?.[0];
  return u ? new URL(`#pair=${code}`, u).href : null;
}

const publicDevice = (d) => ({ id: d.id, name: d.name, createdAt: d.createdAt, lastSeenAt: d.lastSeenAt ?? null, expiresAt: d.expiresAt });

/** The origins a page of this dashboard can have: loopback, each LAN address, and the Tailscale https name. */
export function allowedOrigins({ port, lanHosts = [], httpsOrigins = [] }) {
  const host = (h) => (isIP(h) === 6 ? `[${h}]` : h);
  return new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`, ...lanHosts.map((h) => `http://${host(h)}:${port}`), ...httpsOrigins]);
}

/** The Host headers those origins send. A request naming any other host is refused (DNS rebinding). */
export function allowedHosts(origins) {
  return new Set([...origins].map((o) => new URL(o).host));
}

/**
 * Which user's program opened a connection to this computer's own address, on Linux, read from /proc/net/tcp (the
 * line whose local port is the caller's and whose far end is this server); null where that can't be told (D-361).
 * A one-time code is on the browser's command line, which every user of a Linux computer can read.
 */
export function connectionOwner(socket, { read = (f) => readFileSync(f, "utf8"), platform = process.platform } = {}) {
  if (platform !== "linux" || !socket?.remotePort || !socket?.localPort) return null;
  const port = (a) => parseInt(String(a).split(":").pop(), 16);
  for (const f of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    let text;
    try { text = read(f); } catch { continue; }
    for (const line of String(text).split("\n").slice(1)) {
      const c = line.trim().split(/\s+/);
      if (c.length >= 8 && port(c[1]) === socket.remotePort && port(c[2]) === socket.localPort) { const uid = Number(c[7]); return Number.isInteger(uid) ? uid : null; }
    }
  }
  return null;
}

