// Machine-wide gateway state: cooldowns, observed quota walls and spend. Quotas belong to the
// account, not the process, so every gateway on the machine shares one file. Writes are
// read-modify-write under a lock directory with atomic rename; reads are cached by file identity
// (inode, size and mtime): two writes inside one clock tick share an mtime on Windows, but every
// write renames a new file into place, so the inode changes.
import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

export function defaultSharedDir(env = process.env) {
  if (process.platform === "win32") return join(env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "cli-baton");
  if (process.platform === "darwin") return join(homedir(), "Library", "Caches", "cli-baton");
  return join(env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "cli-baton");
}

function fileKey(file) {
  const st = statSync(file, { bigint: true });
  return `${st.ino}:${st.size}:${st.mtimeNs}`;
}

const EMPTY = () => ({ version: 1, cooldowns: {}, walls: {}, spend: {}, usage: {}, quota: {} });

export class StateStore {
  /** @param {{dir?: string|false, now?: () => number}} opts  dir=false keeps state in memory. */
  constructor({ dir, now = Date.now } = {}) {
    this.now = now;
    this.dir = dir || null;
    this.file = this.dir ? join(this.dir, "state.json") : null;
    this.mem = EMPTY();
    this.cache = null;
    this.key = "";
    if (this.dir) mkdirSync(this.dir, { recursive: true });
  }

  read() {
    if (!this.file) return this.mem;
    let k;
    try { k = fileKey(this.file); } catch { this.key = ""; return (this.cache = EMPTY()); }
    if (this.cache && k === this.key) return this.cache;
    try { this.cache = { ...EMPTY(), ...JSON.parse(readFileSync(this.file, "utf8")) }; } catch { this.cache = EMPTY(); }
    this.key = k;
    return this.cache;
  }

  // fn(state) mutates a fresh copy; persisted atomically under the lock.
  update(fn) {
    if (!this.file) { fn(this.mem); return this.mem; }
    const unlock = this.lock();
    try {
      let s;
      try { s = { ...EMPTY(), ...JSON.parse(readFileSync(this.file, "utf8")) }; } catch { s = EMPTY(); }
      fn(s);
      this.prune(s);
      const tmp = `${this.file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      writeFileSync(tmp, JSON.stringify(s));
      renameSync(tmp, this.file);
      this.cache = s;
      try { this.key = fileKey(this.file); } catch { this.key = ""; }
      return s;
    } finally { unlock(); }
  }

  lock() {
    const l = join(this.dir, "state.lock");
    const start = this.now();
    for (;;) {
      try { mkdirSync(l); return () => rmSync(l, { recursive: true, force: true }); } catch {
        // A lock older than 10 s belongs to a crashed process.
        try { if (Date.now() - statSync(l).mtimeMs > 10000) { rmSync(l, { recursive: true, force: true }); continue; } } catch { continue; }
        if (Date.now() - start > 5000) { rmSync(l, { recursive: true, force: true }); continue; }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3);
      }
    }
  }

  prune(s) {
    const now = this.now();
    for (const [k, c] of Object.entries(s.cooldowns)) if (c.until <= now) delete s.cooldowns[k];
    for (const k of Object.keys(s.walls)) s.walls[k] = s.walls[k].slice(-20);
    for (const k of Object.keys(s.quota ?? {})) s.quota[k] = s.quota[k].slice(-48);
  }

  // ---- cooldowns ----
  cooldown(targetId) {
    const c = this.read().cooldowns[targetId];
    return c && c.until > this.now() ? c : null;
  }

  setCooldown(targetIds, { until, cls, code, reason, hint, provider }) {
    this.update((s) => {
      for (const id of targetIds) {
        const prev = s.cooldowns[id];
        if (prev && prev.until > until) continue; // never shorten an existing cooldown
        s.cooldowns[id] = { until, cls, code, reason: String(reason ?? "").slice(0, 300), ...(hint ? { hint: String(hint).slice(0, 600) } : {}), setAt: this.now() };
      }
      if (cls === "quota" && provider) {
        // Remember how much was used before the wall: input for pre-wall checkpoints.
        const u = s.usage[provider] ?? { calls: 0, tokens: 0, since: this.now() };
        (s.walls[provider] ??= []).push({ at: this.now(), until, calls: u.calls, tokens: u.tokens });
        s.usage[provider] = { calls: 0, tokens: 0, since: until };
      }
    });
  }

  clearCooldown(targetId) { this.update((s) => { if (targetId) delete s.cooldowns[targetId]; else s.cooldowns = {}; }); }

  // ---- usage since the last wall (per provider) ----
  recordUsage(provider, tokens) {
    this.update((s) => {
      const u = (s.usage[provider] ??= { calls: 0, tokens: 0, since: this.now() });
      u.calls += 1; u.tokens += tokens;
    });
  }

  // Fraction of the typical pre-wall usage already consumed (null without history).
  wallPressure(provider) {
    const s = this.read();
    const walls = (s.walls[provider] ?? []).filter((w) => w.calls > 0);
    const u = s.usage[provider];
    if (walls.length < 2 || !u) return null;
    const recent = walls.slice(-5);
    const typicalCalls = Math.min(...recent.map((w) => w.calls));
    return typicalCalls > 0 ? u.calls / typicalCalls : null;
  }

  // ---- quota snapshots (official signals, see quota.js) ----
  recordQuota(snapshot) {
    if (!snapshot?.provider) return;
    this.update((s) => {
      const list = ((s.quota ??= {})[snapshot.provider] ??= []);
      const last = list[list.length - 1];
      // Keep at most one snapshot per minute per provider (plus any change of allowed).
      if (last && snapshot.at - last.at < 60000 && last.allowed === snapshot.allowed) list[list.length - 1] = snapshot;
      else list.push(snapshot);
    });
  }

  quota(provider) { const l = this.read().quota?.[provider]; return l?.length ? l[l.length - 1] : null; }
  quotaHistory(provider) { return this.read().quota?.[provider] ?? []; }
  quotaProviders() { return Object.keys(this.read().quota ?? {}); }

  // ---- spend (metered providers) ----
  spent(provider, period) {
    const sp = this.read().spend[provider];
    if (!sp) return 0;
    const key = periodKey(period, this.now());
    return sp[key] ?? 0;
  }

  addSpend(provider, usd) {
    if (!(usd > 0)) return;
    this.update((s) => {
      const sp = (s.spend[provider] ??= {});
      for (const p of ["day", "month"]) { const k = periodKey(p, this.now()); sp[k] = (sp[k] ?? 0) + usd; }
      // keep the last 3 months of keys
      const keys = Object.keys(sp).sort();
      while (keys.length > 100) delete sp[keys.shift()];
    });
  }
}

function periodKey(period, now) {
  const d = new Date(now);
  const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  return period === "month" ? ym : `${ym}-${String(d.getDate()).padStart(2, "0")}`;
}

export function nextPeriodStart(period, now) {
  const d = new Date(now);
  if (period === "month") return new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

export const stateFileExists = (dir) => existsSync(join(dir, "state.json"));
