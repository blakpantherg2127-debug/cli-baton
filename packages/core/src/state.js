// Machine-wide gateway state: cooldowns, observed quota walls and spend. Quotas belong to the
// account, not the process, so every gateway on the machine shares one file. Writes are
// read-modify-write under a lock directory with atomic rename; reads are cached by file identity
// (inode, size and mtime): two writes inside one clock tick share an mtime on Windows, but every
// write renames a new file into place, so the inode changes.
import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, statSync, existsSync, readdirSync, cpSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

// On Windows the state lives in %USERPROFILE%\.cli-baton\state, not %LOCALAPPDATA%: apps from the
// Microsoft Store (Claude desktop among them) get a private copy of %LOCALAPPDATA%, so cli-baton run
// in their terminal and in a normal one kept two states that never met (D-192).
// CLI_BATON_STATE_DIR overrides it on every platform.
export function defaultSharedDir(env = process.env, platform = process.platform) {
  if (env.CLI_BATON_STATE_DIR) return env.CLI_BATON_STATE_DIR;
  if (platform === "win32") {
    const dir = join(env.USERPROFILE || homedir(), ".cli-baton", "state");
    const legacy = legacySharedDir(env);
    if (legacy) moveLegacyStateOnce(legacy, dir);
    return dir;
  }
  if (platform === "darwin") return join(homedir(), "Library", "Caches", "cli-baton");
  return join(env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "cli-baton");
}

/** Where Windows state lived before D-192. */
export function legacySharedDir(env = process.env) {
  const base = env.LOCALAPPDATA || (env.USERPROFILE ? join(env.USERPROFILE, "AppData", "Local") : null);
  return base ? join(base, "cli-baton") : null;
}

// Left where they are: the install scripts' app folder, scratch work folders, and relay worktrees
// (git records their absolute paths, and the relays that own them keep working from there).
const LEGACY_KEEP = new Set(["watch.log", "app", "work", "worktrees", "moved.json"]);
export const LEGACY_MARKER = "moved.json";
/** The watcher's log is written there to this day: a folder with only that is no old state (D-290). */
export function holdsOldState(dir) {
  try { return readdirSync(dir).some((n) => n !== "watch.log" && n !== LEGACY_MARKER); } catch { return false; }
}
/** True when the watcher's log (and cli-baton's own marker) is all there is in it. */
export function onlyWatcherLog(dir) {
  try { return readdirSync(dir).includes("watch.log") && !holdsOldState(dir); } catch { return false; }
}
const moved = new Set();

/**
 * Copies the old Windows state into the new folder, once per copy of the old folder. The marker goes
 * in the old folder: inside a Store app that is the app's private copy, so its state and a normal
 * terminal's each come across once and meet in the new folder. Nothing in the old folder is changed
 * or deleted but the marker. A file already in the new folder wins, except the relay registry and the
 * event log, which are merged. Returns what was copied, or null when there was nothing to do.
 */
export function moveLegacyStateOnce(from, to, now = Date.now()) {
  const key = `${from}|${to}`;
  if (moved.has(key)) return null;
  moved.add(key);
  try {
    if (from === to || !existsSync(from) || existsSync(join(from, LEGACY_MARKER)) || !holdsOldState(from)) return null;
    mkdirSync(to, { recursive: true });
    const copied = [];
    for (const name of readdirSync(from)) {
      if (LEGACY_KEEP.has(name) || name.endsWith(".lock") || name.endsWith(".tmp")) continue;
      const src = join(from, name), dst = join(to, name);
      if (!existsSync(dst)) { cpSync(src, dst, { recursive: true, errorOnExist: false, force: false }); copied.push(name); continue; }
      if (name === "relays.json" && mergeRegistry(src, dst)) copied.push(name);
      else if (name === "events.jsonl" && mergeEvents(src, dst)) copied.push(name);
    }
    writeFileSync(join(from, LEGACY_MARKER), JSON.stringify({ to, at: now, copied }) + "\n");
    return { from, to, copied };
  } catch { return null; } // never in the way: the old state stays where it was
}

/**
 * Where state lives, for `cli-baton doctor` (D-195): the folder and why it is that one, and on
 * Windows the old folder (before D-192), whether its state was copied, and a watcher an older
 * cli-baton started there that is still running (it keeps writing to the old folder).
 */
export function stateLocation({ env = process.env, platform = process.platform, alive = pidAlive } = {}) {
  const dir = defaultSharedDir(env, platform);
  const out = { dir, fromEnv: Boolean(env.CLI_BATON_STATE_DIR), legacy: null };
  const legacy = platform === "win32" ? legacySharedDir(env) : null;
  if (!legacy || legacy === dir || !holdsOldState(legacy)) return out;
  const marker = readJson(join(legacy, LEGACY_MARKER));
  let pid = null;
  try { pid = Number(readFileSync(join(legacy, "watch.pid"), "utf8").trim()) || null; } catch { /* none */ }
  out.legacy = { dir: legacy, copiedAt: marker?.at ?? null, watcher: pid && pid !== process.pid && alive(pid) ? pid : null };
  return out;
}

/** Lines for `doctor`: "✓ …" when all is well, "! …" for what to do. */
export function stateLocationLines(loc) {
  const lines = [`✓ cli-baton's state (cooldowns, quota history, relay list, token) is in ${loc.dir}${loc.fromEnv ? " (set by CLI_BATON_STATE_DIR)" : ""}; each project's sessions and relays are in its own .clibaton/ folder`];
  const L = loc.legacy;
  if (!L) return lines;
  lines.push(L.copiedAt ? `✓ the old state in ${L.dir} was copied here on ${new Date(L.copiedAt).toLocaleString()}; relays started before that keep their worktrees there` : `! the old state in ${L.dir} hasn't been copied here yet; any cli-baton command copies it`);
  if (L.watcher) lines.push(`! a watcher started by an older cli-baton is still running (PID ${L.watcher}) and still uses ${L.dir}: stop it and run \`cli-baton watch\` again, so it uses ${loc.dir}`);
  return lines;
}

function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } }

function readJson(f) { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } }
function writeAtomic(f, text) { const tmp = `${f}.${process.pid}.tmp`; writeFileSync(tmp, text); renameSync(tmp, f); }

function mergeRegistry(src, dst) {
  const a = readJson(src), b = readJson(dst);
  if (!a?.relays || !b?.relays) return false;
  const extra = Object.keys(a.relays).filter((k) => !(k in b.relays));
  if (!extra.length) return false;
  for (const k of extra) b.relays[k] = a.relays[k];
  writeAtomic(dst, JSON.stringify(b, null, 2) + "\n");
  return true;
}

function mergeEvents(src, dst, keep = 1000) {
  const parse = (f) => readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((e) => e?.id);
  const mine = parse(dst), ids = new Set(mine.map((e) => e.id));
  const extra = parse(src).filter((e) => !ids.has(e.id));
  if (!extra.length) return false;
  const all = [...mine, ...extra].sort((x, y) => (x.at ?? 0) - (y.at ?? 0)).slice(-keep);
  writeAtomic(dst, all.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return true;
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
