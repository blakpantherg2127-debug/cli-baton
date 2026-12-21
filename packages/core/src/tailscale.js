// `cli-baton dashboard --tailscale` (D-186): the loopback dashboard, reachable over HTTPS from the
// user's own tailnet only, through `tailscale serve`. Never `funnel`, which would put it on the
// internet. The mapping is made in Tailscale's foreground mode (no --bg): it belongs to the
// `tailscale serve` process cli-baton starts, and ends with that process (Tailscale's own design:
// a foreground config lives only as long as its CLI session). cli-baton stops it on exit and
// Ctrl-C. If cli-baton is killed outright (Task Manager, kill -9), that process can outlive it and
// keep the mapping, pointing at a port nothing listens on, until it is ended too. Other serve mappings are never touched, and a port one of
// them already uses is not taken.
import { findCli, runProcess, startProcess } from "./process.js";
import { GatewayError } from "./errors.js";

/** HTTPS ports tried in order, skipping any that an existing serve mapping uses. */
export const SERVE_PORTS = [443, 8443, 10000];

export function tailscaleBin(env = process.env) {
  return findCli("tailscale", { env, envVar: "TAILSCALE_BIN", candidates: process.platform === "win32" ? ["C:\\Program Files\\Tailscale\\tailscale.exe"] : process.platform === "darwin" ? ["/Applications/Tailscale.app/Contents/MacOS/Tailscale"] : [] });
}

async function json(bin, args, env) {
  const r = await runProcess({ bin, args, env, timeoutMs: 20000 });
  if (r.code !== 0) return { error: String(r.stderr || r.stdout).trim().split("\n")[0]?.slice(0, 200) || `exit ${r.code}` };
  try { return { value: JSON.parse(r.stdout) }; } catch { return { error: "its output is not JSON" }; }
}

/** This machine's tailnet name, or why Tailscale can't be used: { dnsName } | { reason }. */
export async function tailscaleState(bin, env) {
  if (!bin) return { reason: "Tailscale isn't installed (or set TAILSCALE_BIN to its command-line program)" };
  const s = await json(bin, ["status", "--json"], env);
  if (s.error) return { reason: `tailscale status failed: ${s.error}` };
  const st = s.value ?? {};
  if (st.BackendState !== "Running") return { reason: `Tailscale is ${String(st.BackendState ?? "not running").toLowerCase()}: run \`tailscale up\` and sign in first` };
  const dnsName = String(st.Self?.DNSName ?? "").replace(/\.$/, "");
  if (!dnsName) return { reason: "Tailscale gave this machine no MagicDNS name; turn on MagicDNS and HTTPS certificates in the admin console" };
  return { dnsName };
}

/** The HTTPS ports already used by any serve mapping (background or another foreground session). */
export function usedServePorts(cfg) {
  const used = new Set();
  const add = (c) => {
    for (const p of Object.keys(c?.TCP ?? {})) used.add(Number(p));
    for (const hp of Object.keys(c?.Web ?? {})) { const m = /:(\d+)$/.exec(hp); if (m) used.add(Number(m[1])); }
  };
  add(cfg);
  for (const fg of Object.values(cfg?.Foreground ?? {})) add(fg);
  return used;
}

/**
 * Serves http://127.0.0.1:<port> over HTTPS on this tailnet. Resolves { url, origin, host, stop }
 * once Tailscale says it is available; `stop()` ends the `tailscale serve` process, and with it
 * the mapping. Rejects with a plain reason otherwise. Never calls `tailscale funnel`.
 */
export async function startTailscaleServe({ port, env = process.env, bin = tailscaleBin(env), timeoutMs = 30000, onNote = () => {} }) {
  const state = await tailscaleState(bin, env);
  if (state.reason) throw new GatewayError(state.reason, { code: "CONFIG_INVALID" });
  const cfg = await json(bin, ["serve", "status", "--json"], env);
  const used = usedServePorts(cfg.value ?? {});
  const https = SERVE_PORTS.find((p) => !used.has(p));
  if (!https) throw new GatewayError(`Tailscale serve already uses ports ${SERVE_PORTS.join(", ")} on this machine; cli-baton won't take one over`, { code: "CONFIG_INVALID" });
  const proc = startProcess({ bin, args: ["serve", `--https=${https}`, `http://127.0.0.1:${port}`], env });
  const host = https === 443 ? state.dnsName : `${state.dnsName}:${https}`;
  const origin = `https://${host}`;
  let out = "";
  const ready = await new Promise((resolve) => {
    const t = setTimeout(() => resolve({ ok: false, why: "Tailscale didn't say the page is available within 30 seconds" }), timeoutMs);
    const seen = (chunk) => {
      const before = out;
      out += chunk;
      // Tailscale may ask, once, for HTTPS certificates to be enabled: show the link it prints.
      for (const line of out.slice(before.length).split(/\r?\n/)) if (/https:\/\/login\.tailscale\.com\//.test(line)) onNote(line.trim());
      if (out.includes("Available within your tailnet")) { clearTimeout(t); resolve({ ok: true }); }
    };
    proc.child.stdout?.on("data", (c) => seen(String(c)));
    proc.child.stderr?.on("data", (c) => seen(String(c)));
    proc.exited.then((code) => { clearTimeout(t); resolve({ ok: false, why: `tailscale serve stopped (exit ${code}): ${out.trim().split("\n").at(-1)?.slice(0, 200) ?? ""}` }); });
  });
  if (!ready.ok) { await proc.stop(); throw new GatewayError(ready.why, { code: "CONFIG_INVALID" }); }
  return { url: `${origin}/`, origin, host, httpsPort: https, stop: () => proc.stop() };
}
