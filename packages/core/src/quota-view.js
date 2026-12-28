// Local quota view: `cli-baton quota --serve`. A small page on 127.0.0.1 with usage per window,
// time to reset, predicted wall time and cooldowns, refreshed every minute. The page itself holds no
// data; /quota.json needs the bearer token (passed in the URL fragment, which never reaches the
// server log). Live Codex reads are rate-limited to one per 2 minutes.
import { windowLabel, limitName } from "./words.js";
import { createServer } from "node:http";
import { tokenMatches } from "./server.js";
import { blockingWindow, hasRoom, predictFromHistory } from "./quota.js";
import { GatewayError } from "./errors.js";

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

export async function quotaReport(gw, { refresh = false } = {}) {
  const now = Date.now();
  const rows = await gw.quota({ refresh });
  return {
    at: now,
    providers: rows.map((r) => {
      const s = r.snapshot;
      const w = s ? blockingWindow(s, now) : null;
      return {
        provider: r.provider, adapter: r.adapter,
        allowed: s?.allowed ?? (hasRoom(s, now) || null), source: s?.source ?? null, seenAt: s?.at ?? null,
        windows: (s?.windows ?? []).map((x) => ({ name: x.name, usedPercent: x.usedPercent, resetsAt: x.resetsAt, blocking: x === w })),
        predictedWall: predictFromHistory(r.history, { now }),
        cooldowns: r.cooldowns.map((c) => ({ target: c.target, until: c.until, code: c.code ?? c.cls ?? null })),
        error: r.error
      };
    })
  };
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>cli-baton quota</title><style>
:root{--bg:#fbfbfa;--fg:#1d1d1b;--muted:#6b6b66;--line:#e4e3de;--ok:#2f7d4f;--warn:#b26b00;--bad:#b3261e;--bar:#e9e8e3}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--fg:#ecebe6;--muted:#9a9993;--line:#2c2c2a;--ok:#5cc58a;--warn:#e0a03a;--bad:#ff7a70;--bar:#2a2a28}}
body{margin:0;font:15px/1.45 system-ui,sans-serif;background:var(--bg);color:var(--fg)}main{max-width:760px;margin:0 auto;padding:24px 16px}
h1{font-size:20px;margin:0 0 4px}p.sub{color:var(--muted);margin:0 0 20px}.card{border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:0 0 12px}
.head{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}.name{font-weight:600}.st{font-size:13px;font-weight:600}.ok{color:var(--ok)}.warn{color:var(--warn)}.bad{color:var(--bad)}
.w{margin-top:10px}.wl{display:flex;justify-content:space-between;font-size:13px;color:var(--muted)}.bar{height:8px;background:var(--bar);border-radius:4px;overflow:hidden;margin-top:4px}
.fill{height:100%;border-radius:4px}.note{font-size:13px;color:var(--muted);margin-top:8px}code{font-size:12px}</style></head><body><main>
<h1>Quota</h1><p class="sub" id="sub">Loading…</p><div id="list"></div></main><script>
const token=new URLSearchParams(location.hash.slice(1)).get("token")||localStorage.getItem("clibaton-token")||"";
if(token)try{localStorage.setItem("clibaton-token",token);history.replaceState(null,"",location.pathname)}catch{}
const rel=(t)=>{if(!t)return"";const d=t-Date.now(),a=Math.abs(d),m=Math.round(a/60000),h=Math.floor(m/60);if(!m)return d>0?"in under a minute":"just now";const s=h>=48?Math.round(h/24)+" days":h?h+"h "+(m%60)+"m":m+"m";return d>0?"in "+s:s+" ago"};
${windowLabel}
${limitName}
const esc=(s)=>String(s??"").replace(/[&<>"]/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"})[c]);
async function load(){const r=await fetch("/quota.json",{headers:{authorization:"Bearer "+token}});
if(r.status===401){document.getElementById("sub").textContent="Open the link printed by cli-baton quota --serve (it carries the token).";return}
const d=await r.json();document.getElementById("sub").textContent="Official signals · updated "+new Date(d.at).toLocaleTimeString();
document.getElementById("list").innerHTML=d.providers.map((p)=>{const st=p.allowed===false?["bad","refused"]:p.cooldowns.length?["warn","cooling"]:p.allowed?["ok","allowed"]:["","no signal yet"];
const ws=p.windows.map((w)=>{if(w.resetsAt&&w.resetsAt<=Date.now())return '<div class="w"><div class="wl"><span>'+esc(limitName(w.name))+'</span><span>has reset since '+rel(w.resetsAt)+' · no fresh signal yet</span></div></div>';const u=w.usedPercent??0,c=u>=95?"var(--bad)":u>=75?"var(--warn)":"var(--ok)";return '<div class="w"><div class="wl"><span>'+esc(limitName(w.name))+(w.blocking?" · blocking":"")+'</span><span>'+(w.usedPercent??"?")+'%'+(w.resetsAt?" · resets "+rel(w.resetsAt):"")+'</span></div><div class="bar"><div class="fill" style="width:'+Math.min(100,u)+'%;background:'+c+'"></div></div></div>'}).join("");
const notes=[];if(p.predictedWall)notes.push("At the current pace this hits its limit "+rel(p.predictedWall)+".");for(const c of p.cooldowns)notes.push(esc(c.target)+" cooling until "+new Date(c.until).toLocaleString()+" ("+esc(c.code)+")");if(p.error)notes.push("refresh failed: "+esc(p.error));
return '<div class="card"><div class="head"><span class="name">'+esc(p.provider)+'</span><span class="st '+st[0]+'">'+st[1]+'</span></div>'+(ws||'<div class="note">'+(p.adapter==="claude"?"Claude reports quota during calls.":"No official quota signal for this backend; only walls are seen.")+'</div>')+(notes.length?'<div class="note">'+notes.join("<br>")+'</div>':"")+(p.source?'<div class="note">source: <code>'+esc(p.source)+'</code></div>':"")+'</div>'}).join("")}
load();setInterval(load,60000);</script></body></html>`;

/** Starts the quota view. Returns { url, close }. */
export async function serveQuotaView({ gateway, token, host = "127.0.0.1", port = 4110 }) {
  if (!LOOPBACK.has(host)) throw new GatewayError(`refusing to listen on ${host}: the quota view is loopback only`, { code: "CONFIG_INVALID" });
  let lastLive = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const sec = { "cache-control": "no-store", "x-frame-options": "DENY", "content-security-policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'" };
    try {
      if (req.method === "GET" && url.pathname === "/") { res.writeHead(200, { ...sec, "content-type": "text/html; charset=utf-8" }); return res.end(PAGE); }
      if (req.method === "GET" && url.pathname === "/quota.json") {
        if (!tokenMatches(req.headers.authorization, token)) { res.writeHead(401, { ...sec, "content-type": "application/json" }); return res.end(JSON.stringify({ error: "token required" })); }
        const live = Date.now() - lastLive > 120000;
        if (live) lastLive = Date.now();
        const body = await quotaReport(gateway, { refresh: live });
        res.writeHead(200, { ...sec, "content-type": "application/json" });
        return res.end(JSON.stringify(body));
      }
      res.writeHead(404, sec); res.end();
    } catch (e) { res.writeHead(500, sec); res.end(JSON.stringify({ error: gateway.redact(String(e?.message ?? e)) })); }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, host, resolve); });
  const a = server.address();
  return { url: `http://${a.family === "IPv6" ? `[${a.address}]` : a.address}:${a.port}`, close: () => new Promise((r) => server.close(() => r())) };
}
