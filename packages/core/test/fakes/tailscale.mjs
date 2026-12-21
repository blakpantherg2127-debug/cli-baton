#!/usr/bin/env node
// A stand-in for the `tailscale` CLI (D-186): only what `dashboard --tailscale` uses, from
// Tailscale's own source (cmd/tailscale/cli/serve_v2.go). Never contacts a tailnet.
// Env: FAKE_TS_LOG (file: each call's arguments, and "stopped" when a foreground serve ends),
//      FAKE_TS_BACKEND (default Running), FAKE_TS_SERVE (JSON for `serve status --json`),
//      FAKE_TS_MODE: "" | "cert" (asks to enable HTTPS first) | "silent" (never says it is ready) | "fail".
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
const log = (line) => { if (process.env.FAKE_TS_LOG) appendFileSync(process.env.FAKE_TS_LOG, line + "\n"); };
log(JSON.stringify(args));
const name = "box.tail1234.ts.net";
if (args[0] === "status" && args.includes("--json")) {
  process.stdout.write(JSON.stringify({ BackendState: process.env.FAKE_TS_BACKEND ?? "Running", Self: { DNSName: `${name}.` }, CurrentTailnet: { MagicDNSSuffix: "tail1234.ts.net" } }));
  process.exit(0);
}
if (args[0] === "serve" && args[1] === "status") { process.stdout.write(process.env.FAKE_TS_SERVE ?? "{}"); process.exit(0); }
if (args[0] === "serve") {
  const https = /^--https=(\d+)$/.exec(args.find((a) => a.startsWith("--https=")) ?? "")?.[1] ?? "443";
  const mode = process.env.FAKE_TS_MODE ?? "";
  if (mode === "fail") { process.stderr.write("error: serve config denied\n"); process.exit(1); }
  if (mode === "cert") process.stdout.write("To enable HTTPS certificates, visit:\n\n\thttps://login.tailscale.com/f/serve?node=abc\n\n");
  const stop = () => { log("stopped"); process.exit(0); };
  process.on("SIGTERM", stop); process.on("SIGINT", stop);
  if (mode !== "silent") setTimeout(() => process.stdout.write(`Available within your tailnet:\n\nhttps://${name}${https === "443" ? "" : `:${https}`}/\n|-- proxy ${args.at(-1)}\n\nPress Ctrl+C to exit.\n`), 50);
  setInterval(() => {}, 1000);
} else { process.stderr.write(`fake tailscale: unknown command ${args.join(" ")}\n`); process.exit(2); }
