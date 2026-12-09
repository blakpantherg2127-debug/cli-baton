// Fake HTTP backend for API adapters (OpenAI-compatible, Gemini API, Ollama), for CI machines
// without keys. Modes: ok | quota | ratelimit | auth | balance | transient | garbage | empty | hang.
import { createServer } from "node:http";

export async function createFakeHttp({ mode = "ok" } = {}) {
  const state = { mode, requests: [] };
  const sockets = new Set();
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    let json = null;
    try { json = body ? JSON.parse(body) : null; } catch { /* ignore */ }
    state.requests.push({ method: req.method, url: req.url, headers: req.headers, body: json });
    const m = state.mode;
    if (m === "hang") return; // never answers; the client must abort
    const err = (status, message, extra = {}) => { res.writeHead(status, { "content-type": "application/json", ...extra }); res.end(JSON.stringify({ error: { message, status: extra["x-status"] ?? undefined } })); };
    if (m === "quota") return err(429, "You exceeded your current quota. Resource exhausted, retry in 40s.", { "retry-after": "40" });
    if (m === "ratelimit") return err(429, "Rate limit reached for requests", { "retry-after": "7" });
    if (m === "auth") return err(401, "Incorrect API key provided");
    if (m === "balance") return err(402, "Insufficient Balance");
    if (m === "transient") return err(503, "The model is overloaded. Please try again later.");
    if (m === "garbage") { res.writeHead(200, { "content-type": "text/html" }); res.end("<html>oops</html>"); return; }
    const isGemini = /:(?:stream)?[gG]enerateContent/.test(req.url);
    const isOllama = req.url.startsWith("/api/");
    const schema = isGemini ? json?.generationConfig?.responseSchema : isOllama ? json?.format : json?.response_format?.json_schema?.schema;
    const wantsJson = Boolean(schema) || json?.response_format?.type === "json_object";
    let text = m === "empty" ? "" : wantsJson ? JSON.stringify(example(schema)) : `fake http: ${lastUser(json, isGemini).slice(0, 40)}`;
    if (wantsJson && !schema) text = JSON.stringify({ answer: 5 });
    const stream = json?.stream === true || /streamGenerateContent/.test(req.url);
    if (isOllama && req.url === "/api/tags") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ models: [{ name: "llama3.2:3b" }] })); return; }
    if (isGemini) {
      const payload = (t) => ({ candidates: [{ content: { parts: [{ text: t }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 5 }, modelVersion: "fake-gemini" });
      if (stream) { res.writeHead(200, { "content-type": "text/event-stream" }); for (const part of chunks(text)) res.write(`data: ${JSON.stringify(payload(part))}\n\n`); res.end(); return; }
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(payload(text))); return;
    }
    if (isOllama) {
      if (stream) { res.writeHead(200, { "content-type": "application/x-ndjson" }); for (const part of chunks(text)) res.write(JSON.stringify({ message: { content: part }, done: false }) + "\n"); res.end(JSON.stringify({ done: true, model: json.model, prompt_eval_count: 12, eval_count: 5 }) + "\n"); return; }
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ model: json.model, message: { content: text }, prompt_eval_count: 12, eval_count: 5 })); return;
    }
    const headers = { "content-type": stream ? "text/event-stream" : "application/json", "x-ratelimit-limit-requests": "100", "x-ratelimit-remaining-requests": m === "nearlimit" ? "2" : "90" };
    if (stream) {
      res.writeHead(200, headers);
      for (const part of chunks(text)) res.write(`data: ${JSON.stringify({ model: json.model, choices: [{ delta: { content: part } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 5 } })}\n\n`);
      res.end("data: [DONE]\n\n");
      return;
    }
    res.writeHead(200, headers);
    res.end(JSON.stringify({ model: json?.model, choices: [{ message: { role: "assistant", content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 5 } }));
  });
  server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url, state,
    setMode: (m) => { state.mode = m; },
    close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); })
  };
}

function lastUser(json, gemini) {
  if (gemini) return json?.contents?.at(-1)?.parts?.[0]?.text ?? "";
  return json?.messages?.filter((m) => m.role === "user").at(-1)?.content ?? "";
}
function chunks(t) { return t.match(/[\s\S]{1,6}/g) ?? [""]; }
function example(schema) {
  if (!schema || typeof schema !== "object") return "example";
  const type = String(Array.isArray(schema.type) ? schema.type[0] : schema.type ?? (schema.properties ? "object" : "string")).toLowerCase();
  if (schema.enum) return schema.enum[0];
  if (type === "object") return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([k, v]) => [k, example(v)]));
  if (type === "array") return [example(schema.items)];
  if (type === "integer" || type === "number") return 5;
  if (type === "boolean") return true;
  return "example";
}
