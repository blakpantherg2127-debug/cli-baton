// JSON-RPC over stdio (newline-delimited) for long-lived agent servers: `codex app-server`
// (messages without a "jsonrpc" field) and ACP agents such as `agy acp` (JSON-RPC 2.0).
import { startProcess } from "./process.js";
import { GatewayError } from "./errors.js";

export class RpcClient {
  /**
   * @param {{ bin: string, args?: string[], cwd?: string, env?: object, jsonrpc?: boolean,
   *           onNotification?: (method: string, params: any) => void,
   *           onRequest?: (method: string, params: any) => any, label?: string }} o
   */
  constructor(o) {
    this.o = { jsonrpc: true, label: o.bin, ...o };
    this.proc = startProcess({ bin: o.bin, args: o.args, cwd: o.cwd, env: o.env });
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = "";
    this.closed = false;
    let buf = "";
    this.proc.child.stdout.setEncoding("utf8");
    this.proc.child.stdout.on("data", (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) this.handle(line);
      }
    });
    this.proc.child.stderr.setEncoding("utf8");
    this.proc.child.stderr.on("data", (c) => { this.stderr = (this.stderr + c).slice(-8000); });
    this.proc.child.stdin.on("error", () => {});
    this.proc.exited.then((code) => {
      this.closed = true;
      const err = new GatewayError(`${this.o.label} exited (code ${code})${this.stderr ? `: ${this.stderr.trim().split("\n").slice(-3).join(" | ")}` : ""}`, { code: "BACKEND_UNAVAILABLE" });
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    });
  }

  handle(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; } // non-protocol noise
    if (msg.id != null && (msg.result !== undefined || msg.error !== undefined) && msg.method === undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new GatewayError(`${this.o.label} ${p.method} failed: ${msg.error.message ?? JSON.stringify(msg.error)}`, { code: "BACKEND_ERROR", details: msg.error }));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method && msg.id != null) { // server -> client request
      Promise.resolve()
        .then(() => (this.o.onRequest ? this.o.onRequest(msg.method, msg.params) : Promise.reject(new Error(`unsupported request ${msg.method}`))))
        .then((result) => this.write({ id: msg.id, result: result ?? null }), (e) => this.write({ id: msg.id, error: { code: -32601, message: String(e?.message ?? e) } }));
      return;
    }
    if (msg.method) this.o.onNotification?.(msg.method, msg.params);
  }

  write(obj) {
    if (this.closed) return;
    const out = this.o.jsonrpc ? { jsonrpc: "2.0", ...obj } : obj;
    this.proc.child.stdin.write(JSON.stringify(out) + "\n");
  }

  request(method, params, { timeoutMs = 60000, signal } = {}) {
    if (this.closed) return Promise.reject(new GatewayError(`${this.o.label} is not running`, { code: "BACKEND_UNAVAILABLE" }));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new GatewayError(`${this.o.label} ${method} timed out after ${timeoutMs} ms`, { code: "TIMEOUT" })); }, timeoutMs);
      const done = (fn) => (v) => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); fn(v); };
      const onAbort = () => { this.pending.delete(id); done(reject)(signal.reason instanceof GatewayError ? signal.reason : new GatewayError("cancelled by the caller", { code: "CANCELLED" })); };
      if (signal?.aborted) { onAbort(); return; }
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, { method, resolve: done(resolve), reject: done(reject) });
      this.write({ id, method, params: params ?? null });
    });
  }

  notify(method, params) { this.write(params === undefined ? { method } : { method, params }); }

  close() { this.closed = true; return this.proc.stop(); }
}
