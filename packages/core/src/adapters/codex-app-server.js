// Codex app-server (JSON-RPC over stdio, marked experimental by Codex). Used for:
//   - the official quota signal: account/rateLimits/read (no model quota is spent)
//   - an opt-in turn driver: thread/start | thread/resume, turn/start, item/completed, turn/completed
// Approval requests from the server are declined, never approved: cli-baton adds no permissions.
// The client never calls account/rateLimitResetCredit/consume or anything that spends quota.
import { RpcClient } from "../rpc.js";
import { GatewayError } from "../errors.js";
import { fromCodexRateLimits } from "../quota.js";
import { VERSION } from "../version.js";

const CLIENT_INFO = { name: "cli-baton", version: VERSION };
const FORBIDDEN = /rateLimitResetCredit|sendAddCreditsNudge|login\/start|logout/;

// Server -> client requests. cli-baton cannot ask a human, so it grants nothing.
export function declineRequest(method) {
  if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") return { decision: "decline" };
  if (method === "applyPatchApproval" || method === "execCommandApproval") return { decision: "abort" };
  if (method === "item/permissions/requestApproval") return { permissions: [] };
  return Promise.reject(new Error(`cli-baton does not handle ${method}; configure Codex's own approval policy for unattended work`));
}

export async function openAppServer({ bin, env, cwd, onNotification, timeoutMs = 30000 }) {
  const rpc = new RpcClient({
    bin, args: ["app-server"], env, cwd, jsonrpc: false, label: "codex app-server",
    onNotification,
    // Approvals: decline. The user's own Codex config decides what runs without asking.
    onRequest: declineRequest
  });
  const request = rpc.request.bind(rpc);
  rpc.request = (method, params, o) => (FORBIDDEN.test(method) ? Promise.reject(new GatewayError(`cli-baton never calls ${method}`, { code: "INVALID_REQUEST" })) : request(method, params, o));
  try {
    await rpc.request("initialize", { clientInfo: CLIENT_INFO }, { timeoutMs });
    rpc.notify("initialized");
  } catch (e) { await rpc.close(); throw e; }
  return rpc;
}

/**
 * Models this account may use (`model/list`), default first. A model pinned in the user's
 * config.toml can be outside this list (it then fails with "model not supported"), so detection
 * pins the account's own default instead of trusting the config.
 * @returns {Promise<Array<{ id: string, isDefault: boolean }>>}
 */
export async function listCodexModels({ bin, env, timeoutMs = 30000 }) {
  // One wait for the whole read: a Codex that doesn't answer holds whoever asked for at most that long.
  const until = Date.now() + timeoutMs;
  const rpc = await openAppServer({ bin, env, timeoutMs });
  try {
    const r = await rpc.request("model/list", {}, { timeoutMs: Math.max(1, until - Date.now()) });
    const list = (r?.data ?? r?.models ?? []).map((m) => ({ id: m.id ?? m.model, isDefault: Boolean(m.isDefault) })).filter((m) => m.id);
    return list.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  } finally { await rpc.close(); }
}

/** Official Codex quota snapshot via a short-lived app-server. */
export async function readCodexQuota({ bin, env, now = Date.now() }) {
  const rpc = await openAppServer({ bin, env });
  try {
    const resp = await rpc.request("account/rateLimits/read", null, { timeoutMs: 30000 });
    return fromCodexRateLimits(resp, { now });
  } finally { await rpc.close(); }
}

/**
 * One turn on the app-server. Returns text, thread id, usage and the structured items a coding
 * handoff needs (plan, commands, file changes).
 */
export async function runAppServerTurn({ bin, env, cwd, model, prompt, threadId, outputSchema, sandbox, approvalPolicy, signal, timeoutMs, now = Date.now }) {
  const items = [];
  let usage = null, quota = null, completed = null, failure = null;
  let resolveDone;
  const done = new Promise((r) => (resolveDone = r));
  const rpc = await openAppServer({
    bin, env, cwd,
    onNotification: (method, params) => {
      if (method === "item/completed" && params?.item) items.push(params.item);
      else if (method === "thread/tokenUsage/updated") usage = params?.tokenUsage ?? usage;
      else if (method === "account/rateLimits/updated") quota = fromCodexRateLimits(params, { now: now() }) ?? quota;
      else if (method === "turn/completed") { completed = params?.turn; resolveDone(); }
      else if (method === "error") { failure = params; resolveDone(); }
    }
  });
  const onAbort = () => resolveDone();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const threadParams = { cwd, model: model ?? null, sandbox: sandbox ?? null, approvalPolicy: approvalPolicy ?? null };
    const t = threadId
      ? await rpc.request("thread/resume", { threadId, ...threadParams }, { timeoutMs: 60000, signal })
      : await rpc.request("thread/start", threadParams, { timeoutMs: 60000, signal });
    const id = t?.thread?.id ?? threadId;
    await rpc.request("turn/start", { threadId: id, input: [{ type: "text", text: prompt }], ...(outputSchema ? { outputSchema } : {}) }, { timeoutMs: 60000, signal });
    const timer = setTimeout(() => { failure = { message: `turn did not complete within ${timeoutMs} ms` }; resolveDone(); }, timeoutMs ?? 300000);
    await done;
    clearTimeout(timer);
    if (signal?.aborted) throw signal.reason instanceof GatewayError ? signal.reason : new GatewayError("cancelled by the caller", { code: "CANCELLED" });
    if (failure) throw new GatewayError(`codex app-server: ${failure.message ?? failure.error?.message ?? JSON.stringify(failure)}`);
    if (completed?.status && completed.status !== "completed") throw new GatewayError(`codex turn ${completed.status}: ${completed.error?.message ?? "no details"}`);
    const messages = items.filter((i) => i.type === "agentMessage" && typeof i.text === "string");
    return {
      text: messages.length ? messages[messages.length - 1].text : "",
      threadId: id,
      usage,
      quota,
      plan: items.filter((i) => i.type === "plan").pop() ?? null,
      commands: items.filter((i) => i.type === "commandExecution"),
      fileChanges: items.filter((i) => i.type === "fileChange"),
      items
    };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await rpc.close();
  }
}
