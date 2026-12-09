// HTTP client for `cli-baton serve` (the job runner never shares process state with it).
import { getEnv } from "./env.js";

export class GatewayCallError extends Error {
  constructor(status, error) {
    super(error?.message ?? `HTTP ${status}`);
    this.status = status;
    this.code = error?.code ?? null;
    this.cls = error?.class ?? null;
    this.hint = error?.hint ?? null;
    this.retryAt = error?.retry_at ?? null;
    this.attempts = error?.attempts ?? [];
  }
}

export class GatewayClient {
  constructor({ url = getEnv("CLI_BATON_URL", "http://127.0.0.1:4100"), token = getEnv("CLI_BATON_TOKEN"), timeoutMs = 15 * 60 * 1000 } = {}) {
    this.url = url.replace(/\/+$/, "");
    this.token = token;
    this.timeoutMs = timeoutMs;
  }

  async request(path, { method = "GET", body } = {}) {
    let res;
    try {
      res = await fetch(`${this.url}${path}`, {
        method,
        headers: { "content-type": "application/json", authorization: `Bearer ${this.token}` },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (e) {
      throw new GatewayCallError(0, { code: "GATEWAY_UNREACHABLE", class: "gateway", message: `cli-baton at ${this.url} unreachable: ${e?.cause?.code ?? e.message}` });
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    if (!res.ok) throw new GatewayCallError(res.status, json?.error ?? { message: text.slice(0, 300) });
    return json;
  }

  chat(body) { return this.request("/v1/chat/completions", { method: "POST", body }); }
  status() { return this.request("/status"); }
}
