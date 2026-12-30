// Fake `codex app-server` for CI: newline-delimited JSON-RPC without a "jsonrpc" field, like the
// real one. FAKE_AS_MODE: ok | approval | fail | hang | mute (answers nothing at all, as a stuck Codex). Logs every request to FAKE_AS_LOG.
import { appendFileSync } from "node:fs";

const mode = process.env.FAKE_AS_MODE ?? "ok";
const log = (m) => { if (process.env.FAKE_AS_LOG) appendFileSync(process.env.FAKE_AS_LOG, JSON.stringify(m) + "\n"); };
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
let buf = "", nextServerId = 1000;
const pendingApproval = new Map();

process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) handle(JSON.parse(line));
  }
});

function handle(m) {
  log(m);
  if (mode === "mute") return;
  if (m.id != null && m.method === undefined) { // response to our approval request
    const k = pendingApproval.get(m.id);
    if (k) { pendingApproval.delete(m.id); finishTurn(k.threadId, `approval answer: ${JSON.stringify(m.result)}`); }
    return;
  }
  if (m.method === "initialize") return send({ id: m.id, result: { userAgent: "fake", platformFamily: "test" } });
  if (m.method === "initialized") return;
  // FAKE_AS_RESETS: how many banked limit resets the account has (D-323).
  if (m.method === "account/rateLimits/read") return send({ id: m.id, result: { ordinaryUsageAllowed: false, ...(process.env.FAKE_AS_RESETS ? { rateLimitResetCredits: { availableCount: Number(process.env.FAKE_AS_RESETS), credits: [] } } : {}), rateLimits: { planType: "plus", primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 }, secondary: { usedPercent: 16, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 86400 * 6 } } } });
  if (m.method === "model/list") return send({ id: m.id, result: { data: [{ id: "gpt-old", isDefault: false }, { id: "gpt-account-default", isDefault: true }] } });
  if (m.method === "thread/start" || m.method === "thread/resume") return send({ id: m.id, result: { thread: { id: m.params.threadId ?? "thread-fake-1" }, model: "fake", cwd: m.params.cwd } });
  if (m.method === "turn/start") {
    send({ id: m.id, result: { turn: { id: "turn-1", status: "inProgress" } } });
    const threadId = m.params.threadId;
    if (mode === "hang") return;
    if (mode === "fail") return send({ method: "turn/completed", params: { threadId, turn: { id: "turn-1", status: "failed", error: { message: "usage limit reached, resets in 1h" } } } });
    send({ method: "item/completed", params: { threadId, turnId: "turn-1", completedAtMs: Date.now(), item: { type: "plan", steps: [{ step: "rename helper", status: "completed" }, { step: "update callers", status: "pending" }] } } });
    send({ method: "item/completed", params: { threadId, turnId: "turn-1", completedAtMs: Date.now(), item: { type: "commandExecution", command: "npm test", exitCode: 1, status: "completed" } } });
    if (mode === "approval") {
      const id = nextServerId++;
      pendingApproval.set(id, { threadId });
      return send({ id, method: "item/commandExecution/requestApproval", params: { threadId, command: "rm -rf build" } });
    }
    return finishTurn(threadId, m.params.outputSchema ? JSON.stringify({ answer: 5 }) : `fake app-server: ${m.params.input?.[0]?.text?.slice(0, 40)}`);
  }
  if (m.id != null) send({ id: m.id, error: { code: -32601, message: `unknown method ${m.method}` } });
}

function finishTurn(threadId, text) {
  send({ method: "item/completed", params: { threadId, turnId: "turn-1", completedAtMs: Date.now(), item: { type: "agentMessage", id: "msg-1", text } } });
  send({ method: "thread/tokenUsage/updated", params: { threadId, turnId: "turn-1", tokenUsage: { total: { inputTokens: 120, outputTokens: 12 } } } });
  send({ method: "account/rateLimits/updated", params: { rateLimits: { primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 } } } });
  send({ method: "turn/completed", params: { threadId, turn: { id: "turn-1", status: "completed" } } });
}

setInterval(() => {}, 1 << 30);
