// `cli-baton dashboard`: one local page for everything cli-baton is doing on this machine. Running
// and queued relays (with the agent on each and how far it got), each agent's state, limit and
// reset time, what the relays spent, and every task's verification result. Loopback only; the
// page holds no data, and /dashboard.json needs the bearer token (passed in the URL fragment, which
// never reaches a server log), like `quota --serve`.
import { createServer } from "node:http";
import { FINAL_STATUSES } from "./relay-status.js";
import { existsSync, readdirSync, statSync, openSync, readSync, closeSync, mkdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { claudeProjectsDir } from "./locate.js";
import { join, resolve, basename } from "node:path";
import { tokenMatches } from "./server.js";
import { listRelays, gitError } from "./relay.js";
import { readQueue } from "./relay-queue.js";
import { readRegistry, pidAlive } from "./supervise.js";
import { quotaReport } from "./quota-view.js";
import { refreshClaudeUsage } from "./claude-usage.js";
import { trackRecordFor } from "./track-record.js";
import { learnerFor, checkMerges } from "./learn.js";
import { GatewayError } from "./errors.js";

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
// Finished includes the relays that stopped short of done: waiting for an approval that nobody
// could give, refused one, or not shown to do what was asked (D-142). Only "done" is success.
const FINISHED = FINAL_STATUSES;
const MAX_FINISHED = 30;

/** The project folders to show: every relay this machine registered, and the current folder. */
export function projectFolders({ registryDir = null, cwd = null } = {}) {
  const set = new Set();
  if (cwd) set.add(resolve(cwd));
  if (registryDir) for (const r of Object.values(readRegistry(registryDir).relays ?? {})) if (r?.cwd) set.add(resolve(r.cwd));
  return [...set].filter((d) => existsSync(join(d, ".clibaton")));
}

/** Where a relay is now: running (a live process), waiting for a reset, paused, or finished. */
function phase(st, alive) {
  if (FINISHED.has(st.status)) return "finished";
  if (st.status === "waiting" || (st.waitingUntil && st.status === "running" && alive)) return "waiting";
  if (st.status === "running") return alive ? "running" : "interrupted";
  return st.status ?? "unknown";
}

/**
 * Whether completion verification checked more than the relay's own test command: the test count
 * against the baseline, an acceptance check, or a fresh checkout. A relay run without it (an old
 * state, or the library's baseline: false) passed its tests and nothing else, and is shown so.
 */
function fullCheck(st, v) {
  return Boolean((st.baseline?.tests?.passed > 0) || v.checks?.length || v.clean || st.protect?.length);
}
const isVerified = (r) => r.status === "done" && Boolean(r.verification?.ok && r.verification.full);

function relayRow(st, project, now, alive) {
  const p = phase(st, alive);
  const v = st.verification;
  const used = [...new Set((st.turns ?? []).map((t) => t.target))];
  return {
    project, id: st.id ?? null, goal: st.goal ?? null, branch: st.branch ?? null, status: st.status, phase: p,
    agent: st.inFlight?.target ?? null, agents: used, turns: st.turns?.length ?? 0, switches: st.switches?.length ?? 0,
    startedAt: st.startedAt ?? null, endedAt: st.endedAt ?? null, awaiting: st.pendingApproval && !FINISHED.has(st.status) ? (st.pendingApproval.kind === "review" ? "a review" : "a check of what was asked") : null, waitingUntil: st.waitingUntil && st.waitingUntil > now ? st.waitingUntil : null,
    tests: st.turns?.at(-1)?.tests?.summary ?? st.baseline?.tests?.summary ?? null,
    spent: st.spent ?? { input: 0, output: 0, usd: 0 },
    spentChecks: st.spentBy?.checks ? st.spentBy.checks.input + st.spentBy.checks.output : 0,
    // Which brief the agents got (D-177): off, lean, standard, or standard with a reading of the goal.
    brief: st.brief?.variant ?? null, spentBrief: st.spentBy?.brief ? st.spentBy.brief.input + st.spentBy.brief.output : 0,
    apiUsd: Number.isFinite(st.spent?.apiUsd) ? st.spent.apiUsd : null, apiUnknown: st.spent?.apiUnknown ?? 0,
    verification: v ? { ok: Boolean(v.ok), full: fullCheck(st, v), note: v.note ?? null, problems: v.problems ?? [], checks: (v.checks ?? []).map((c) => ({ command: c.hidden ? `hidden: ${c.command}` : c.command, ok: c.exitCode === 0 })), clean: v.clean ? Boolean(v.clean.ok) : null, sha: v.sha ? String(v.sha).slice(0, 12) : null }
      : st.pendingVerification?.length ? { ok: false, full: false, problems: st.pendingVerification, note: null, checks: [], clean: null, sha: null } : null,
    // Relays from before D-168 stored git's progress lines in their message; shown without them.
    summary: st.summary ? gitError(st.summary) : null,
    merge: st.merge ? { into: st.merge.into, clean: st.merge.clean, conflicts: st.merge.conflicts ?? [] } : null
  };
}

/**
 * Everything the page shows, as data. `cwds` are project folders (see projectFolders).
 * @returns {Promise<object>}
 */
export async function dashboardReport(gw, { cwds = [], projects = null, now = Date.now(), quota = true, refresh = false, alive = pidAlive, learnMerges = true } = {}) {
  // A project is a folder with its state in .clibaton, or (for the bench and embedders) any state folder.
  const list = projects ?? cwds.map((cwd) => ({ name: basename(cwd), path: cwd, stateDir: join(cwd, ".clibaton") }));
  const relays = [], queued = [], states = [];
  for (const { name: project, path, stateDir } of list) {
    const view = { stateDir };
    const byId = new Map();
    for (const st of listRelays(view)) {
      states.push(st);
      const row = relayRow(st, project, now, st.pid ? alive(st.pid) : false);
      row.path = path ?? null;
      relays.push(row);
      if (st.id) byId.set(st.id, row);
    }
    const q = readQueue(view);
    if (q?.tasks) {
      const running = q.status === "running" && q.pid && alive(q.pid);
      for (const t of q.tasks) {
        if (byId.has(t.id)) { byId.get(t.id).queue = true; continue; } // started: shown as a relay
        if (FINISHED.has(t.status)) continue;
        queued.push({ project, path: path ?? null, id: t.id, goal: t.goal, status: t.status, notBefore: t.notBefore && t.notBefore > now ? t.notBefore : null, queueRunning: Boolean(running) });
      }
    }
  }
  const order = { running: 0, waiting: 1, interrupted: 2, paused: 3, finished: 9 };
  relays.sort((a, b) => (order[a.phase] ?? 5) - (order[b.phase] ?? 5) || (b.endedAt ?? b.startedAt ?? 0) - (a.endedAt ?? a.startedAt ?? 0));
  const active = relays.filter((r) => r.phase !== "finished");
  const finished = relays.filter((r) => r.phase === "finished").slice(0, MAX_FINISHED);

  // Agents: each target's state from the gateway, and its provider's official usage windows.
  let providers = [];
  if (quota) { try { providers = (await quotaReport(gw, { refresh })).providers; } catch { providers = []; } }
  const byProvider = new Map(providers.map((p) => [p.provider, p]));
  // A limit hit in Claude Code itself (cli-baton wasn't running it) is in Claude Code's own logs,
  // read only: the window and when it resets. Claude reports no percentage there (D-168).
  const claudeWall = readClaudeWall(gw.env, now);
  const agents = gw.status().targets.map((t) => {
    const p = byProvider.get(t.provider);
    // A window that has reset since it was read says nothing about now (found for real: "seven_day ·
    // 100% used" beside "ready", with a reset 40 hours ago). Only windows still open count (D-167).
    const open = (p?.windows ?? []).filter((x) => !x.resetsAt || x.resetsAt > now);
    open.sort((a, b) => Number(Boolean(b.blocking)) - Number(Boolean(a.blocking)) || (b.usedPercent ?? 0) - (a.usedPercent ?? 0));
    const windows = open.map((w) => ({ name: w.name, usedPercent: w.usedPercent ?? null, resetsAt: w.resetsAt ?? null, readAt: p?.seenAt ?? null }));
    const w = windows[0] ?? null;
    const stale = !w && (p?.windows ?? []).length > 0;
    return {
      target: t.target, adapter: t.adapter, provider: t.provider, model: t.model ?? null, state: t.state,
      until: t.until ?? null, code: t.code ?? null, reason: t.reason ?? null, agentMode: Boolean(t.capabilities?.agentMode),
      window: w, windows,
      ...(t.adapter === "claude" && claudeWall && t.state === "ready" ? { claudeWall } : {}),
      ...(stale ? { usageNote: "reset since its last reading; no fresh reading yet" } : {}),
      predictedWall: p?.predictedWall ?? null
    };
  });

  // Spending: what each relay's turns reported (tokens, and dollars where the backend prices them).
  const spending = { total: { input: 0, output: 0, usd: 0 }, byAgent: {} };
  for (const r of relays) for (const k of ["input", "output", "usd"]) spending.total[k] += Number(r.spent?.[k]) || 0;
  spending.checks = relays.reduce((n, r) => n + (r.spentChecks || 0), 0);
  // At API list prices (D-173): what subscriptions don't show. Runs with no known price are counted.
  spending.apiUsd = relays.reduce((n, r) => n + (r.apiUsd || 0), 0);
  spending.apiUnknown = relays.reduce((n, r) => n + (r.apiUnknown || 0), 0);
  // Relays from before API prices were recorded: their tokens aren't in the API figure, and the page says so.
  const unpriced = relays.filter((r) => r.apiUsd == null && ((r.spent?.input || 0) + (r.spent?.output || 0)) > 0);
  spending.unpriced = { relays: unpriced.length, tokens: unpriced.reduce((n, r) => n + r.spent.input + r.spent.output, 0) };
  for (const st of states) {
    for (const t of st.turns ?? []) {
      const a = (spending.byAgent[t.target] ??= { turns: 0, input: 0, output: 0, usd: 0, apiUsd: 0 });
      a.turns++; a.input += Number(t.usage?.input) || 0; a.output += Number(t.usage?.output) || 0; a.usd += Number(t.usage?.usd) || 0; a.apiUsd += Number(t.usage?.apiUsd) || 0;
    }
  }

  const verified = relays.filter((r) => r.verification);
  return {
    at: now,
    counts: { running: active.filter((r) => r.phase === "running").length, waiting: active.filter((r) => r.phase === "waiting").length, interrupted: active.filter((r) => r.phase === "interrupted").length, queued: queued.length, finished: relays.length - active.length, verified: verified.filter(isVerified).length },
    relays: active, queued, finished, agents, spending,
    trackRecord: (() => { try { return trackRecordFor(gw).table(); } catch { return []; } })(),
    // What cli-baton learned from its own relays (D-178); merges are checked first, at most every 10 minutes.
    learned: await (async () => { try { if (learnMerges) await checkMerges(gw); return learnerFor(gw).summary(); } catch { return null; } })(),
    projects: list.map((p) => ({ name: p.name, path: p.path ?? null }))
  };
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>cli-baton</title><style>
:root{--bg:#fbfbfa;--fg:#1d1d1b;--muted:#6b6b66;--line:#e4e3de;--ok:#2f7d4f;--warn:#b26b00;--bad:#b3261e;--bar:#e9e8e3;--chip:#f1f0ec}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--fg:#ecebe6;--muted:#9a9993;--line:#2c2c2a;--ok:#5cc58a;--warn:#e0a03a;--bad:#ff7a70;--bar:#2a2a28;--chip:#222220}}
*{box-sizing:border-box}body{margin:0;font:15px/1.45 system-ui,sans-serif;background:var(--bg);color:var(--fg)}main{max-width:980px;margin:0 auto;padding:24px 16px 48px}
h1{font-size:20px;margin:0 0 2px}h2{font-size:15px;margin:28px 0 10px;color:var(--muted);font-weight:600;text-transform:uppercase;letter-spacing:.04em}p.sub{color:var(--muted);margin:0 0 8px}
.stats{display:flex;gap:10px;flex-wrap:wrap;margin:14px 0 0}.stat{border:1px solid var(--line);border-radius:10px;padding:10px 14px;min-width:120px}.stat b{display:block;font-size:22px}.stat span{font-size:13px;color:var(--muted)}
.card{border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin:0 0 10px}.row{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}.goal{font-weight:600}
.muted{color:var(--muted);font-size:13px}.chip{display:inline-block;background:var(--chip);border-radius:6px;padding:1px 7px;font-size:12px;margin:2px 4px 0 0}
.ok{color:var(--ok)}.warn{color:var(--warn)}.bad{color:var(--bad)}.st{font-size:13px;font-weight:600;white-space:nowrap}
.bar{height:6px;background:var(--bar);border-radius:3px;overflow:hidden;margin-top:6px}.fill{height:100%}
table{width:100%;border-collapse:collapse;font-size:14px}td,th{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--muted);font-weight:600;font-size:13px}
ul{margin:6px 0 0 18px;padding:0}code{font-size:12px}.empty{color:var(--muted);font-size:14px}</style></head><body><main>
<h1>cli-baton</h1><p class="sub" id="sub">Loading…</p><div class="stats" id="stats"></div>
<h2>Running and waiting</h2><div id="relays"></div>
<h2>Queued</h2><div id="queued"></div>
<h2>Agents</h2><div id="agents"></div><p class="muted"><button id="rc" type="button">Refresh Claude usage</button> <span id="rcs">makes one tiny Claude call (Haiku, one word), which uses a sliver of the usage it reads</span></p>
<h2>Spending</h2><div id="spend"></div>
<h2>Verification</h2><div id="finished"></div>
<h2>What cli-baton learned</h2><div id="learned"></div>
</main><script>
const token=new URLSearchParams(location.hash.slice(1)).get("token")||localStorage.getItem("clibaton-token")||"";
if(token)try{localStorage.setItem("clibaton-token",token);history.replaceState(null,"",location.pathname)}catch{}
const $=(id)=>document.getElementById(id);
const esc=(s)=>String(s??"").replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const rel=(t)=>{if(!t)return"";const d=t-Date.now(),a=Math.abs(d),m=Math.round(a/60000),h=Math.floor(m/60),s=h?h+"h "+(m%60)+"m":m+"m";return d>0?"in "+s:s+" ago"};
const at=(t)=>t?new Date(t).toLocaleString([], {month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}):"";
const num=(n)=>Number(n||0).toLocaleString();const usd=(n)=>n?"$"+Number(n).toFixed(2):"";
const PH={running:["ok","running"],waiting:["warn","waiting for a reset"],interrupted:["bad","interrupted"],paused:["warn","paused"]};
const ST={done:["ok","done"],stuck:["bad","stuck"],limit:["warn","stopped at a limit"],unavailable:["bad","no agent available"],"needs-review":["warn","not done: needs a review"],"changes-requested":["bad","not done: changes requested"],unverified:["bad","not done: not shown to do what was asked"]};
function verif(v,status){if(!v)return'<div class="muted">not verified yet</div>';
 const head=v.ok&&!v.full?'<span class="warn">~ its tests pass, nothing more was checked</span>':v.ok&&status==="done"?'<span class="ok">✓ verified</span>':v.ok?'<span class="ok">✓ verification passed</span>':'<span class="bad">✗ not verified</span>';
 const checks=v.checks.map((c)=>'<span class="chip '+(c.ok?"ok":"bad")+'">'+(c.ok?"✓ ":"✗ ")+esc(c.command)+'</span>').join("");
 const clean=v.clean===null?"":'<span class="chip '+(v.clean?"ok":"bad")+'">'+(v.clean?"✓":"✗")+' fresh checkout</span>';
 return '<div>'+head+(v.sha?' <span class="muted">on '+esc(v.sha)+'</span>':'')+(v.note?' <span class="muted">· '+esc(v.note)+'</span>':'')+'</div>'+(checks||clean?'<div>'+checks+clean+'</div>':'')+(v.problems.length?'<ul>'+v.problems.map((p)=>'<li class="muted">'+esc(p)+'</li>').join("")+'</ul>':'')}
function relay(r){const ph=r.phase==="waiting"&&r.awaiting?["warn","waiting for "+r.awaiting]:PH[r.phase]||ST[r.status]||["",r.status];
 const where=esc(r.project)+(r.branch?' · <code>'+esc(r.branch)+'</code>':'');
 const now=r.agent?'on <b>'+esc(r.agent)+'</b> now':r.waitingUntil?'resumes '+rel(r.waitingUntil):'';
 const spend=r.spent&&(r.spent.input||r.spent.output)?num(r.spent.input+r.spent.output)+' tokens'+(r.spentChecks?' ('+num(r.spentChecks)+' on checks)':'')+(r.apiUsd?' · ≈'+usd(r.apiUsd)+' at API prices':'')+(r.spent.usd?' · '+usd(r.spent.usd):''):'';
 return '<div class="card"><div class="row"><span class="goal">'+esc(r.goal||"(picked up session)")+'</span><span class="st '+ph[0]+'">'+esc(ph[1])+'</span></div>'+
 '<div class="muted">'+where+' · '+(r.turns===1?"1 turn":r.turns?r.turns+" turns":"no turns yet")+(r.agents.length?' on '+r.agents.map(esc).join(", "):'')+(r.switches?' · switched '+r.switches+'×':'')+(now?' · '+now:'')+(r.tests?' · tests: '+esc(r.tests):'')+(spend?' · '+spend:'')+(r.brief?' · brief: '+esc(r.brief)+(r.spentBrief?' ('+num(r.spentBrief)+' tokens)':''):'')+(r.startedAt?' · started '+rel(r.startedAt):'')+'</div>'+
 (r.phase==="interrupted"?'<div class="muted">its process stopped (a crash, a reboot or a kill) before it finished; <code>cli-baton relay --resume-all</code> picks it up where it was</div>'+'<div class="muted"><button type="button" class="resume" data-path="'+esc(r.path)+'" data-id="'+esc(r.id)+'">Resume</button> <span class="rs">'+esc(said[(r.path??"")+"|"+(r.id??"")]||"")+'</span></div>':'')+(r.phase==="finished"?verif(r.verification,r.status)+(r.summary?'<div class="muted" style="white-space:pre-line">'+esc(r.summary)+'</div>':''):(r.verification?verif(r.verification,r.status):''))+(r.merge?'<div class="muted">'+(r.merge.clean?'merges cleanly into '+esc(r.merge.into):'conflicts with '+esc(r.merge.into)+' in '+r.merge.conflicts.map(esc).join(", "))+'</div>':'')+'</div>'}
async function load(){const res=await fetch("/dashboard.json",{headers:{authorization:"Bearer "+token}});
 if(res.status===401){$("sub").textContent="Open the link printed by cli-baton dashboard (it carries the token).";return}
 const d=await res.json();$("sub").textContent=d.projects.length+" project(s) · updated "+new Date(d.at).toLocaleTimeString();
 const c=d.counts;$("stats").innerHTML=[["running",c.running],["waiting",c.waiting],...(c.interrupted?[["interrupted",c.interrupted]]:[]),["queued",c.queued],["finished",c.finished],["done and verified",c.verified]].map(([k,v])=>'<div class="stat"><b>'+v+'</b><span>'+k+'</span></div>').join("");
 $("relays").innerHTML=d.relays.length?d.relays.map(relay).join(""):'<p class="empty">No relay is running.</p>';
 $("queued").innerHTML=d.queued.length?'<table><tr><th>task</th><th>project</th><th>state</th></tr>'+d.queued.map((q)=>'<tr><td>'+esc(q.goal)+'</td><td>'+esc(q.project)+'</td><td>'+(q.notBefore?'waits for a reset, '+rel(q.notBefore):esc(q.status))+(q.queueRunning?'':' <span class="muted">(queue not running)</span>')+'</td></tr>').join("")+'</table>':'<p class="empty">Nothing queued.</p>';
 $("agents").innerHTML='<table><tr><th>agent</th><th>state</th><th>limit</th><th>reset</th></tr>'+d.agents.map((a)=>{const st=a.claudeWall?["warn","at its limit (in Claude Code)"]:a.state==="ready"?["ok","ready"]:a.state==="cooling"?["warn","at its limit"]:a.state==="over-budget"?["warn","over budget"]:["bad",a.state];
  const windows=a.windows??(a.window?[a.window]:[]);
  const entries=a.claudeWall?[null,...windows]:windows.length?windows:[null];
  return entries.map((w,i)=>{const u=w&&w.usedPercent!=null?w.usedPercent:null;const col=u==null?"":u>=95?"var(--bad)":u>=75?"var(--warn)":"var(--ok)";
  const lim=!w&&a.claudeWall?esc(a.claudeWall.window)+' <span class="muted">· seen '+rel(a.claudeWall.seenAt)+' in the Claude Code log</span>':w?esc(w.name)+(u!=null?' · '+u+'% used'+(w.readAt?' <span class="muted">· read '+rel(w.readAt)+'</span>':'')+'<div class="bar"><div class="fill" style="width:'+Math.min(100,u)+'%;background:'+col+'"></div></div>':''):'<span class="muted">'+(a.usageNote?esc(a.usageNote):a.adapter==="claude"?"reported during calls":"no official signal")+'</span>';
  const reset=!w&&a.claudeWall?at(a.claudeWall.resetsAt)+' <span class="muted">('+rel(a.claudeWall.resetsAt)+')</span>':!w&&a.until?at(a.until)+' <span class="muted">('+rel(a.until)+')</span>':w&&w.resetsAt?at(w.resetsAt)+' <span class="muted">('+rel(w.resetsAt)+')</span>':'';
  return '<tr>'+(i?'':'<td rowspan="'+entries.length+'"><b>'+esc(a.target)+'</b><div class="muted">'+esc(a.provider)+(a.model?' · '+esc(a.model):'')+'</div></td><td rowspan="'+entries.length+'" class="'+st[0]+'">'+st[1]+(a.code&&a.state!=="ready"?'<div class="muted">'+esc(a.code)+'</div>':'')+'</td>')+'<td>'+lim+(!i&&a.predictedWall?'<div class="muted">at this pace, limit '+rel(a.predictedWall)+'</div>':'')+'</td><td>'+reset+'</td></tr>'}).join("")}).join("")+'</table>';
 const s=d.spending;const rows=Object.entries(s.byAgent);
 $("spend").innerHTML='<p>'+num(s.total.input)+' input and '+num(s.total.output)+' output tokens across the relays shown'+(s.total.usd?', '+usd(s.total.usd)+' priced':'')+(s.checks?', '+num(s.checks)+' of them on checking the work':'')+'.'+(s.apiUsd?' <b>At API prices: about '+usd(s.apiUsd)+'</b>'+(s.apiUnknown?' <span class="muted">('+s.apiUnknown+' run(s) with no known API price)</span>':'')+'.':'')+(s.unpriced&&s.unpriced.relays?' <span class="muted">Not included: '+s.unpriced.relays+' earlier relay(s), '+num(s.unpriced.tokens)+' tokens, run before API prices were recorded.</span>':'')+' <span class="muted">Subscriptions bill no price per call; the API figure is what the same work would cost on the API (for Claude the figure Claude Code reports, for Codex the OpenAI list prices).</span></p>'+(rows.length?'<table><tr><th>agent</th><th>turns</th><th>tokens</th><th>billed</th><th>at API prices</th></tr>'+rows.map(([k,v])=>'<tr><td>'+esc(k)+'</td><td>'+v.turns+'</td><td>'+num(v.input+v.output)+'</td><td>'+(usd(v.usd)||'<span class="muted">–</span>')+'</td><td>'+(v.apiUsd?'≈'+usd(v.apiUsd):'<span class="muted">–</span>')+'</td></tr>').join("")+'</table>':'');
 $("finished").innerHTML=d.finished.length?d.finished.map(relay).join(""):'<p class="empty">No finished task yet.</p>';
 $("learned").innerHTML=learned(d.learned)}
function learned(l){if(!l||!l.relays)return'<p class="empty">Nothing yet: cli-baton learns from relays as they finish, and from whether you merge their branches.</p>';
 const k=l.kinds.map((k)=>'<tr><td>'+esc(k.kind)+(k.few?' <span class="muted">('+k.relays+' relay'+(k.relays===1?'':'s')+': too few to be sure)</span>':'')+'</td><td>'+(k.best?esc(k.best.arm)+' <span class="muted">'+Math.round(k.best.mean*100)+'% over '+k.best.n+'</span>':'<span class="muted">–</span>')+'</td><td>'+(Object.entries(k.briefs).map(([v,b])=>esc(v)+': '+b.firstTurnDone+'/'+b.relays).join(", ")||'<span class="muted">–</span>')+'</td><td>'+k.verified+' verified, '+k.merged+' merged</td></tr>').join("");
 const c=l.checkers.map((c)=>'<span class="chip '+(c.n>=3&&c.trust<0.5?'bad':'')+'">'+esc(c.id)+' '+Math.round(c.trust*100)+'%'+(c.n<3?' (few)':'')+'</span>').join("");
 return '<table><tr><th>kind of task</th><th>best start</th><th>brief: done on turn 1</th><th>results</th></tr>'+k+'</table>'+(c?'<p class="muted">Checker trust: '+c+'</p>':'')}
const said={};
async function resume(b){const k=b.dataset.path+"|"+b.dataset.id,s=b.parentNode.querySelector(".rs");b.disabled=true;said[k]="starting…";if(s)s.textContent=said[k];
 try{const r=await fetch("/resume",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({project:b.dataset.path,id:b.dataset.id})});const j=await r.json().catch(()=>({}));
  said[k]=j.ok?"resumed (pid "+j.pid+"); log: .clibaton/relay.log":"not resumed: "+(j.reason||j.error||r.status)}
 catch(e){said[k]="not resumed: "+e.message}
 if(s)s.textContent=said[k];b.disabled=false;load().then(null,()=>{})}
if(document.addEventListener)document.addEventListener("click",(e)=>{const b=e.target&&e.target.closest&&e.target.closest("button.resume");if(b)resume(b)});
$("rc").onclick=async()=>{const b=$("rc");b.disabled=true;$("rcs").textContent="asking Claude…";
 try{const r=await fetch("/refresh-claude",{method:"POST",headers:{authorization:"Bearer "+token}});const j=await r.json();
  $("rcs").textContent=j.ok?(j.throttled?"refreshed under a minute ago; showing that reading":"refreshed just now on "+j.target):("not refreshed: "+(j.reason||j.error||r.status));await load();}
 catch(e){$("rcs").textContent="not refreshed: "+e.message}finally{setTimeout(()=>{b.disabled=false},60000)}};
load().catch((e)=>{$("sub").textContent="Could not load: "+e.message});setInterval(()=>load().catch(()=>{}),10000);</script></body></html>`;

/**
 * Starts `cli-baton relay --resume --id <id>` in `cwd` as a detached background process, with the
 * node and the cli-baton this dashboard runs on; its output goes to .clibaton/relay.log. Returns { pid }.
 */
export function launchResume({ cwd, id, node = process.execPath, entry = process.argv[1] }) {
  mkdirSync(join(cwd, ".clibaton"), { recursive: true });
  const log = openSync(join(cwd, ".clibaton", "relay.log"), "a");
  try {
    const child = spawn(node, [entry, "relay", "--resume", "--id", String(id)], { cwd, stdio: ["ignore", log, log], detached: true, windowsHide: true });
    child.on("error", () => {});
    child.unref();
    return { pid: child.pid };
  } finally { closeSync(log); }
}

function readBody(req, limit = 16384) {
  return new Promise((ok, fail) => {
    let size = 0; const parts = [];
    req.on("data", (c) => { size += c.length; if (size > limit) { fail(Object.assign(new Error("request too large"), { status: 413 })); req.destroy(); } else parts.push(c); });
    req.on("end", () => ok(Buffer.concat(parts).toString("utf8")));
    req.on("error", fail);
  });
}

/** Starts the dashboard. Returns { url, close }. `launch` starts a resumed relay (see launchResume); tests pass their own. */
export async function serveDashboard({ gateway, token, host = "127.0.0.1", port = 4120, cwds = () => [], alive, launch = launchResume }) {
  if (!LOOPBACK.has(host)) throw new GatewayError(`refusing to listen on ${host}: the dashboard is loopback only`, { code: "CONFIG_INVALID" });
  if (!token) throw new GatewayError("the dashboard needs a token", { code: "CONFIG_INVALID" });
  let lastLive = 0;
  const resumed = new Map(); // `${path}|${id}` → pid of the process this dashboard started (or "starting")
  const isAlive = alive ?? pidAlive;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const sec = { "cache-control": "no-store", "x-frame-options": "DENY", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'" };
    try {
      if (req.method === "GET" && url.pathname === "/") { res.writeHead(200, { ...sec, "content-type": "text/html; charset=utf-8" }); return res.end(PAGE); }
      if (req.method === "GET" && url.pathname === "/dashboard.json") {
        if (!tokenMatches(req.headers.authorization, token)) { res.writeHead(401, { ...sec, "content-type": "application/json" }); return res.end(JSON.stringify({ error: "token required" })); }
        const live = Date.now() - lastLive > 120000; // live quota reads at most every 2 minutes
        if (live) lastLive = Date.now();
        const body = await dashboardReport(gateway, { cwds: typeof cwds === "function" ? cwds() : cwds, refresh: live, ...(alive ? { alive } : {}) });
        res.writeHead(200, { ...sec, "content-type": "application/json" });
        return res.end(JSON.stringify(body));
      }
      // One small Claude call to read its usage, only when the button asks (D-169).
      if (req.method === "POST" && url.pathname === "/refresh-claude") {
        if (!tokenMatches(req.headers.authorization, token)) { res.writeHead(401, { ...sec, "content-type": "application/json" }); return res.end(JSON.stringify({ error: "token required" })); }
        const r = await refreshClaudeUsage(gateway);
        res.writeHead(200, { ...sec, "content-type": "application/json" });
        return res.end(JSON.stringify(r));
      }
      // Resume one interrupted relay, only one this dashboard's own report lists as interrupted.
      if (req.method === "POST" && url.pathname === "/resume") {
        const send = (status, body) => { res.writeHead(status, { ...sec, "content-type": "application/json" }); return res.end(JSON.stringify(body)); };
        if (!tokenMatches(req.headers.authorization, token)) return send(401, { error: "token required" });
        let ask;
        try { ask = JSON.parse(await readBody(req)); } catch (e) { return send(e.status ?? 400, { ok: false, reason: e.status ? e.message : "the request is not JSON" }); }
        const project = typeof ask?.project === "string" ? ask.project : "", id = typeof ask?.id === "string" || typeof ask?.id === "number" ? String(ask.id) : "";
        if (!project) return send(400, { ok: false, reason: "a project folder and a relay id are needed" });
        // A relay saved by an older cli-baton has no id, and --resume --id needs one.
        if (!id) return send(400, { ok: false, reason: `this relay was saved by an older cli-baton without an id; run \`cli-baton relay --resume-all\` in ${resolve(project)}` });
        const folders = (typeof cwds === "function" ? cwds() : cwds).map((c) => resolve(c));
        const path = resolve(project);
        if (!folders.includes(path)) return send(404, { ok: false, reason: "not a project folder this dashboard knows" });
        const d = await dashboardReport(gateway, { cwds: [path], quota: false, ...(alive ? { alive } : {}) });
        const row = [...d.relays, ...d.finished].find((r) => r.id != null && String(r.id) === id && r.path && resolve(r.path) === path);
        if (!row) return send(404, { ok: false, reason: `no relay ${id} in ${path}` });
        const key = `${path}|${id}`, prev = resumed.get(key);
        if (prev === "starting" || (prev && isAlive(prev))) return send(409, { ok: false, reason: `already resumed${prev === "starting" ? "" : ` (pid ${prev})`}; it is still running` });
        if (row.phase !== "interrupted") return send(409, { ok: false, reason: `relay ${id} is ${row.phase === "finished" ? row.status : row.phase}, not interrupted` });
        resumed.set(key, "starting"); // no await between the check and this: a second click can't slip in
        let started;
        try { started = await launch({ cwd: path, id }); } catch (e) { resumed.delete(key); throw e; }
        if (!started?.pid) { resumed.delete(key); return send(500, { ok: false, reason: "the relay process did not start" }); }
        resumed.set(key, started.pid);
        return send(200, { ok: true, pid: started.pid });
      }
      res.writeHead(404, sec); res.end();
    } catch (e) { res.writeHead(500, { ...sec, "content-type": "application/json" }); res.end(JSON.stringify({ error: gateway.redact(String(e?.message ?? e)) })); }
  });
  await new Promise((ok, fail) => { server.once("error", fail); server.listen(port, host, ok); });
  const a = server.address();
  return { url: `http://${a.family === "IPv6" ? `[${a.address}]` : a.address}:${a.port}`, close: () => new Promise((r) => server.close(() => r())) };
}

export { isVerified };

/** A plain-text summary of the same report, for `cli-baton dashboard --once`. */
/**
 * The latest limit Claude Code recorded in its own logs (the newest few, their last 2 MB each),
 * when it still holds: { window, resetsAt, seenAt }. Claude Code writes `quotaLimits` (and
 * `apiErrorParams.rate_limit_info`) only when a limit refuses a request; no percentage (D-168).
 */
export function readClaudeWall(env = process.env, now = Date.now()) {
  let latest = null;
  try {
    const root = claudeProjectsDir(env);
    const files = [];
    for (const d of readdirSync(root)) { try { for (const f of readdirSync(join(root, d))) if (f.endsWith(".jsonl")) { const fp = join(root, d, f); files.push([fp, statSync(fp).mtimeMs]); } } catch { /* not a folder */ } }
    for (const [fp, mtime] of files.sort((a, b) => b[1] - a[1]).slice(0, 5)) {
      if (now - mtime > 7 * 86400000) break;
      const size = statSync(fp).size, len = Math.min(size, 2 * 1024 * 1024), buf = Buffer.alloc(len);
      const fd = openSync(fp, "r"); try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }
      for (const line of buf.toString("utf8").split("\n")) {
        if (!line.includes('"rateLimitType"')) continue;
        let r; try { r = JSON.parse(line); } catch { continue; }
        const q = r.quotaLimits ?? r.message?.quotaLimits ?? r.apiErrorParams?.rate_limit_info ?? r.message?.apiErrorParams?.rate_limit_info;
        const seenAt = Date.parse(r.timestamp ?? "");
        if (!q?.rateLimitType || !Number.isFinite(seenAt) || (latest && latest.seenAt >= seenAt)) continue;
        latest = { status: q.status ?? null, window: q.rateLimitType, resetsAt: Number(q.resetsAt) ? Number(q.resetsAt) * 1000 : null, seenAt };
      }
    }
  } catch { return null; }
  return latest && latest.status === "rejected" && latest.resetsAt && latest.resetsAt > now ? { window: latest.window, resetsAt: latest.resetsAt, seenAt: latest.seenAt } : null;
}

export function renderDashboardText(d) {
  const lines = [`${d.counts.running} running, ${d.counts.waiting} waiting, ${d.counts.interrupted ? `${d.counts.interrupted} interrupted, ` : ""}${d.counts.queued} queued, ${d.counts.finished} finished (${d.counts.verified} done and verified)`];
  for (const r of d.relays) lines.push(`  ${r.phase.padEnd(11)} ${r.project}: ${r.goal ?? "(picked up)"} · ${r.turns} turn(s)${r.agent ? ` · on ${r.agent}` : ""}${r.brief ? ` · brief: ${r.brief}` : ""}${r.awaiting ? ` · waiting for ${r.awaiting}` : ""}${r.waitingUntil ? ` · resumes ${new Date(r.waitingUntil).toLocaleString()}` : ""}`);
  for (const q of d.queued) lines.push(`  queued      ${q.project}: ${q.goal}`);
  lines.push("Agents:");
  for (const a of d.agents) lines.push(`  ${a.target.padEnd(16)} ${a.state}${a.until ? ` until ${new Date(a.until).toLocaleString()}` : ""}${a.claudeWall ? ` · at its limit in Claude Code (${a.claudeWall.window}) until ${new Date(a.claudeWall.resetsAt).toLocaleString()}` : ""}${a.usageNote ? ` · ${a.usageNote}` : ""}${(a.windows ?? (a.window ? [a.window] : [])).map((w) => ` · ${w.name}${w.usedPercent != null ? ` ${w.usedPercent}% used` : ""}${w.resetsAt ? `, resets ${new Date(w.resetsAt).toLocaleString()}` : ""}`).join("")}`);
  const t = d.spending.total;
  lines.push(`Spending: ${t.input + t.output} tokens${t.usd ? `, $${t.usd.toFixed(2)} priced` : ""}${d.spending.apiUsd ? `, about $${d.spending.apiUsd.toFixed(2)} at API prices` : ""}`);
  if (d.learned?.relays) lines.push(`Learned from ${d.learned.relays} relay(s): ${d.learned.kinds.map((k) => `${k.kind}${k.best ? ` → ${k.best.arm}` : ""}${k.few ? " (too few to be sure)" : ""}`).join("; ")}`);
  if (d.finished.length) lines.push("Finished:");
  const short = { "needs-review": "not done: needs a review", "changes-requested": "not done: the reviewer asked for changes", unverified: "not done: not shown to do what was asked" };
  for (const r of d.finished.slice(0, 10)) lines.push(`  ${r.status.padEnd(11)} ${r.project}: ${r.goal ?? "(picked up)"} · ${short[r.status] ?? (r.verification ? (r.verification.ok ? (r.verification.full && r.status === "done" ? "verified" : r.status === "done" ? "tests pass, nothing more checked" : "verification passed") : `not verified: ${r.verification.problems[0] ?? ""}`) : "no verification")}`);
  return lines.join("\n");
}
