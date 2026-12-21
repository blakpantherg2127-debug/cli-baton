// A simulation of what cli-baton learns (D-178, part C1). Fake agents succeed or fail depending on
// their model tier and on whether their prompt carried concrete criteria, with fake costs. Nothing
// here runs an agent: it shows, with a fixed seed, that the learner (1) converges on the cheapest
// agent that succeeds, (2) picks the brief with criteria when criteria help, and (3) stops trusting
// a checker that raises false alarms. These are properties of the method, not real results.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Learner, seeded } from "../src/learn.js";

const ARMS = [
  // Today's default order: Codex first, then Claude Sonnet, then Opus, then Haiku.
  { target: "codex", arm: "codex:balanced", tier: "balanced", success: 0.85, cost: 0.9, turns: 3 },
  { target: "sonnet", arm: "claude:balanced", tier: "balanced", success: 0.9, cost: 0.2, turns: 1 },
  { target: "opus", arm: "claude:best", tier: "best", success: 0.95, cost: 2.5, turns: 1 },
  { target: "haiku", arm: "claude:fast", tier: "fast", success: 0.15, cost: 0.03, turns: 4 }
];

/** One simulated relay on `arm`: verified with its success rate, merged 9 times in 10 when verified. */
function simulate(arm, rng, id, kind) {
  const ok = rng() < arm.success;
  return { id, kind, first: arm.arm, verified: ok, merged: ok ? rng() < 0.9 : null, turns: arm.turns + (ok ? 0 : 3), apiUsd: arm.cost * (ok ? 1 : 2), at: Date.now(), falseDone: [] };
}

test("simulation: routing converges on the cheapest agent that succeeds, never exploring onto the best tier", () => {
  const rng = seeded(2026);
  const L = new Learner({ rng: seeded(17) });
  const picks = [];
  for (let i = 0; i < 400; i++) {
    const r = L.route("feature/js", ARMS, { small: true });
    L.noteRoute(r.explored);
    const arm = ARMS.find((a) => a.target === r.order[0]);
    picks.push(arm.target);
    L.addOutcome(simulate(arm, rng, `r${i}`, "feature/js"));
  }
  const last = picks.slice(-100);
  const share = (t) => last.filter((x) => x === t).length / last.length;
  assert.equal(picks[0], "codex", "with no evidence, the default comes first");
  assert.ok(share("sonnet") >= 0.75, `Sonnet started ${Math.round(share("sonnet") * 100)}% of the last 100: ${JSON.stringify(Object.fromEntries(ARMS.map((a) => [a.target, share(a.target)])))}`);
  assert.equal(picks.filter((t) => t === "opus").length, 0, "the best tier is never explored onto");
  assert.ok(share("haiku") <= 0.05, "the cheap agent that fails isn't kept");
});

test("simulation: with CLI_BATON_PREFER=best, exploring may try the best tier", () => {
  const L = new Learner({ rng: seeded(4) });
  const rng = seeded(9);
  const tried = new Set();
  for (let i = 0; i < 200; i++) {
    const r = L.route("feature/js", ARMS, { small: true, preferBest: true });
    L.noteRoute(r.explored);
    const arm = ARMS.find((a) => a.target === r.order[0]);
    tried.add(arm.target);
    L.addOutcome(simulate(arm, rng, `p${i}`, "feature/js"));
  }
  assert.ok(tried.has("opus"));
});

test("simulation: the brief with criteria wins where criteria help", () => {
  const rng = seeded(31);
  const L = new Learner({ rng: seeded(8) });
  // Listed with the reading last, so only evidence can move it to the front.
  const options = ["lean", "standard", "standard+sharpen"];
  const firstTurn = { lean: 0.3, standard: 0.4, "standard+sharpen": 0.8 };
  const tokens = { lean: 40000, standard: 40500, "standard+sharpen": 40800 };
  const picks = [];
  for (let i = 0; i < 300; i++) {
    const { variant, explored } = L.briefVariant("feature/js", options, { small: true });
    L.noteRoute(explored);
    picks.push(variant);
    const done = rng() < firstTurn[variant];
    L.addOutcome({ id: `b${i}`, kind: "feature/js", brief: variant, firstTurnDone: done, spend: { work: { tokens: tokens[variant] }, brief: { tokens: variant === "standard+sharpen" ? 300 : 0 } }, at: Date.now() });
  }
  const last = picks.slice(-100);
  assert.ok(last.filter((v) => v === "standard+sharpen").length >= 70, `the reading was chosen ${last.filter((v) => v === "standard+sharpen").length} of the last 100 times`);
});

test("simulation: a checker that raises false alarms loses trust and goes later; an honest one keeps its place", () => {
  const rng = seeded(5);
  const L = new Learner();
  for (let i = 0; i < 40; i++) {
    // "sonnet" wrongly says a met requirement isn't shown 40% of the time; "codex" never does.
    L.noteChecker("sonnet", rng() < 0.4 ? "falseAlarm" : "good");
    L.noteChecker("codex", "good");
  }
  assert.ok(L.trust("sonnet").trust < 0.65 && L.trust("sonnet").trust < L.trust("codex").trust);
  // A few sentences where commands belong (found for real, D-172) push it under one half.
  for (let i = 0; i < 12; i++) L.noteChecker("sonnet", "badCommand");
  assert.ok(L.trust("sonnet").trust < 0.5, `${L.trust("sonnet").trust}`);
  assert.deepEqual(L.orderCheckers(["sonnet", "codex"]), ["codex", "sonnet"]);
});
