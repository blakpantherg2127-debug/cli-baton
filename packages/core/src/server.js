// cli-baton/server: OpenAI-compatible HTTP front end over a Gateway. Loopback only, bearer
// token required. Extensions: x_session_id, x_validate, x_timeout_ms, x_context, x_budget.
import { createServer as createHttpServer } from "node:http";
import { timingSafeEqual, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { GatewayError } from "./errors.js";
import { defaultSharedDir } from "./state.js";
import { SELF } from "./self.js";

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const BODY_LIMIT = 8 * 1024 * 1024;

export function tokenMatches(header, token) {
  const m = String(header ?? "").match(/^Bearer\s+(.+)$/i);
  if (!m || !token) return false;
  const a = Buffer.from(m[1].trim()), b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Token: explicit, CLI_BATON_TOKEN, or generated once into the shared state dir (mode 600).
export function resolveToken({ token, env = process.env, dir = defaultSharedDir(env) } = {}) {
  if (token) return { token, source: "option" };
  if (env.CLI_BATON_TOKEN) return { token: env.CLI_BATON_TOKEN, source: "CLI_BATON_TOKEN" };
  const file = join(dir, "server.token");
  if (existsSync(file)) return { token: readFileSync(file, "utf8").trim(), source: file };
  mkdirSync(dir, { recursive: true });
  const t = randomBytes(24).toString("base64url");
  writeFileSync(file, t + "\n", { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* windows */ }
  return { token: t, source: file, generated: true };
}

export function httpStatusFor(e) {
  if (!(e instanceof GatewayError)) return 500;
  if (e.status && e.status >= 400 && e.status < 600 && e.cls === "invalid-request") return e.status;
  switch (e.cls) {
    case "invalid-request": case "context-overflow": return e.code === "UNKNOWN_MODEL" ? 404 : 400;
    case "budget": return 402;
    case "cancelled": return 499;
    case "timeout": return 504;
    case "exhausted": return e.code === "ALL_TARGETS_FAILED" ? 502 : 503;
    case "stream-interrupted": return 502;
    case "config": return 500;
    default: return 502;
  }
}

function errorBody(e) {
  const g = e instanceof GatewayError ? e : new GatewayError(String(e?.message ?? e), { code: "INTERNAL" });
  return { error: { message: g.message, type: g.code?.toLowerCase() ?? "error", code: g.code, class: g.cls, hint: g.hint, retry_at: g.retryAt ?? null, attempts: g.attempts ?? undefined } };
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > BODY_LIMIT) throw new GatewayError("request body too large", { code: "INVALID_REQUEST", status: 413 });
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new GatewayError("body is not valid JSON", { code: "INVALID_REQUEST" }); }
}

function send(res, status, obj, headers = {}) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(obj));
}

export function optionsFromBody(body, { allowAgent = false } = {}) {
  const rf = body.response_format;
  const o = {};
  if (rf?.type === "json_schema") o.schema = rf.json_schema?.schema ?? rf.schema;
  else if (rf?.type === "json_object") o.schema = { type: "object" };
  if (body.x_validate) o.validate = body.x_validate;
  if (body.temperature != null) o.temperature = body.temperature;
  if (body.max_tokens != null) o.maxTokens = body.max_tokens;
  if (body.x_timeout_ms != null) o.timeoutMs = body.x_timeout_ms;
  if (body.x_session_id != null) o.sessionId = String(body.x_session_id);
  if (body.x_context != null) o.context = body.x_context;
  if (body.x_budget != null) o.budget = body.x_budget;
  if (body.x_cache != null) o.cache = Boolean(body.x_cache);
  if (body.x_mode === "agent") {
    if (!allowAgent) throw new GatewayError("agent mode over HTTP is disabled; start the server with --allow-agent", { code: "INVALID_REQUEST" });
    o.mode = "agent";
    if (body.x_cwd) o.cwd = String(body.x_cwd);
  }
  for (const f of ["tools", "tool_choice", "functions", "function_call", "n", "logprobs"]) if (body[f] !== undefined) throw new GatewayError(`${f} is not supported`, { code: "INVALID_REQUEST" });
  return o;
}

function completion(r, model) {
  return {
    id: r.requestId, object: "chat.completion", created: Math.floor(Date.now() / 1000), model,
    choices: [{ index: 0, message: { role: "assistant", content: r.text }, finish_reason: "stop" }],
    usage: { prompt_tokens: r.usage.input, completion_tokens: r.usage.output, total_tokens: r.usage.input + r.usage.output },
    x_gateway: { target: r.target, model: r.model, session_id: r.sessionId ?? null, handoff: r.handoff ?? null, attempts: r.attempts, cost: r.cost, latency_ms: r.latencyMs, cached: r.cached, context: r.trace ? { used: r.trace.used, budget: r.trace.budget, kept: r.trace.kept, truncated: r.trace.truncated, dropped: r.trace.dropped } : null }
  };
}

/**
 * @param {{ gateway: import("./gateway.js").Gateway, token: string, host?: string, port?: number, allowAgent?: boolean }} o
 * @returns {Promise<{ server: import("node:http").Server, url: string, close: () => Promise<void> }>}
 */
export async function serve({ gateway, token, host = "127.0.0.1", port = 4100, allowAgent = false }) {
  if (!LOOPBACK.has(host)) throw new GatewayError(`refusing to listen on ${host}: cli-baton serves loopback only (127.0.0.1 or ::1)`, { code: "CONFIG_INVALID", hint: "Your CLI logins are personal; exposing them on a network would let others spend them." });
  if (!token || token.length < 16) throw new GatewayError("a bearer token of at least 16 characters is required", { code: "CONFIG_INVALID" });
  const server = createHttpServer(async (req, res) => {
    const ac = new AbortController();
    res.once("close", () => { if (!res.writableEnded) ac.abort(new GatewayError("client disconnected", { code: "CANCELLED" })); });
    const url = new URL(req.url, "http://localhost");
    try {
      // Browsers must not be able to drive the server from another origin.
      if (req.headers.origin && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.origin)) return send(res, 403, errorBody(new GatewayError("cross-origin requests are not allowed", { code: "INVALID_REQUEST" })));
      if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true });
      if (!tokenMatches(req.headers.authorization, token)) return send(res, 401, errorBody(new GatewayError("missing or wrong bearer token", { code: "AUTH_REQUIRED", hint: `Send Authorization: Bearer <token>; \`${SELF} token\` prints it.` })));
      if (req.method === "GET" && url.pathname === "/v1/models") {
        const s = gateway.status();
        const data = [...s.aliases.map((a) => ({ id: a.alias, object: "model", owned_by: "cli-baton", ready: a.available })), ...s.targets.map((t) => ({ id: `@${t.target}`, object: "model", owned_by: t.adapter, ready: t.state === "ready" }))];
        return send(res, 200, { object: "list", data });
      }
      if (req.method === "GET" && url.pathname === "/status") return send(res, 200, gateway.status());
      if (req.method === "GET" && url.pathname.startsWith("/v1/sessions/")) {
        const s = gateway.sessions.get(decodeURIComponent(url.pathname.slice(13)));
        return s ? send(res, 200, s) : send(res, 404, errorBody(new GatewayError("no such session", { code: "INVALID_REQUEST" })));
      }
      if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
        const body = await readJson(req);
        if (typeof body.model !== "string") throw new GatewayError("model is required", { code: "INVALID_REQUEST" });
        const opts = { ...optionsFromBody(body, { allowAgent }), signal: ac.signal };
        if (!body.stream) {
          const r = await gateway.run(body.model, body.messages, opts);
          return send(res, 200, completion(r, body.model));
        }
        const s = gateway.stream(body.model, body.messages, opts);
        let started = false;
        const id = `cg-stream-${Date.now()}`;
        const chunk = (delta, finish = null, extra = {}) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: body.model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`;
        try {
          for await (const ev of s) {
            if (ev.type !== "text" && ev.type !== "done") continue;
            if (!started) { res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" }); res.write(chunk({ role: "assistant" })); started = true; }
            if (ev.type === "text") res.write(chunk({ content: ev.delta }));
            else res.write(chunk({}, "stop", { x_gateway: completion(ev.result, body.model).x_gateway }));
          }
          if (!started) { res.writeHead(200, { "content-type": "text/event-stream" }); }
          res.end("data: [DONE]\n\n");
        } catch (e) {
          if (!started) throw e;
          res.end(`data: ${JSON.stringify(errorBody(e))}\n\ndata: [DONE]\n\n`);
        }
        return;
      }
      return send(res, 404, errorBody(new GatewayError(`no route ${req.method} ${url.pathname}`, { code: "INVALID_REQUEST" })));
    } catch (e) {
      if (res.headersSent) { res.end(); return; }
      const status = httpStatusFor(e);
      const headers = e?.retryAt ? { "retry-after": String(Math.max(1, Math.ceil((e.retryAt - Date.now()) / 1000))) } : {};
      return send(res, status, errorBody(e), headers);
    }
  });
  server.requestTimeout = 0;
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, host, resolve); });
  const addr = server.address();
  const url = `http://${addr.family === "IPv6" ? `[${addr.address}]` : addr.address}:${addr.port}`;
  return { server, url, close: () => new Promise((r) => server.close(() => r())) };
}
