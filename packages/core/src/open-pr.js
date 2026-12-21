// Open a draft pull request for a relay that is already done (D-185): what `relay --pr` does at the
// end of a relay, later, for one that ran without it. Used by `cli-baton relay --open-pr --id <id>`
// and the dashboard's Create PR button. Only a done relay with turns, and only once: a relay that
// already has a pull request gives back its address. The relay's own branch is never pushed.
import { readRelay, writeRelay } from "./relay.js";
import { openDraftPr, prBody } from "./pr.js";
import { ledgerRows } from "./requirements.js";
import { runProcess } from "./process.js";

/** The "Review before you merge" notes a done relay's summary carries. */
export function reviewNotes(summary) {
  const m = /Review before you merge:\n((?:- .*(?:\n|$))+)/.exec(String(summary ?? ""));
  return m ? m[1].split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(2).trim()) : [];
}

/** The first paragraph of a done relay's summary: the line `relay --pr` uses as the commit body. */
const doneLine = (summary) => String(summary ?? "").split(/\n\s*\n/)[0].trim();

/**
 * Opens the draft pull request for relay `id` of the folder `gw` is for.
 * @returns {Promise<{ ok: boolean, url?: string, branch?: string, already?: boolean, reason?: string }>}
 */
export async function openPrFor(gw, { id, repo, openPr = openDraftPr } = {}) {
  const st = readRelay(gw, id ? String(id) : undefined);
  if (!st) return { ok: false, reason: `no relay ${id ?? ""} in this folder`.replace("  ", " ") };
  if (st.pr?.url) return { ok: true, already: true, url: st.pr.url, branch: st.pr.branch };
  if (st.status !== "done") return { ok: false, reason: `relay ${st.id ?? ""} is ${st.status ?? "not finished"}, not done: only done work gets a pull request`.replace("  ", " ") };
  if (!st.turns?.length || !st.branch) return { ok: false, reason: "this relay made no turns, so there is nothing to open a pull request for" };
  const where = repo ?? st.repo ?? gw.cwd;
  const tree = await runProcess({ bin: "git", args: ["rev-parse", `${st.branch}^{tree}`], cwd: where, env: gw.env, timeoutMs: 30000 }).then((r) => (r.code === 0 ? String(r.stdout).trim() : ""), () => "");
  const relayId = String(st.id ?? st.branch.replace(/^baton\/relay-/, ""));
  const lastTests = [...st.turns].reverse().find((t) => t.tests)?.tests ?? null;
  const body = prBody({ goal: st.goal, requirements: st.ledger && tree ? ledgerRows(st.ledger, tree) : [], testsBefore: st.baseline?.tests, testsAfter: lastTests, turns: st.turns, earlySwitches: st.earlySwitches?.length ?? 0, rollbacks: st.rollbacks?.length ?? 0, review: reviewNotes(st.summary), relayId, branch: st.branch });
  const p = await openPr({ repo: where, branch: st.branch, into: st.into, base: st.base, relayId, goal: st.goal, summary: doneLine(st.summary), kind: st.kind, body, env: gw.env });
  st.pr = { branch: p.branch, ...(p.url ? { url: p.url } : {}), ...(p.pushed ? { pushed: true } : {}), ...(p.problem ? { problem: p.problem } : {}) };
  writeRelay(gw, st);
  return p.url ? { ok: true, url: p.url, branch: p.branch } : { ok: false, branch: p.branch, reason: p.problem };
}
