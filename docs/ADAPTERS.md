# Writing an adapter

An adapter turns one compiled request into one backend call. The gateway takes care of routing,
retries, cooldowns, budgets, validation, sessions and context. An adapter only has to talk to its
backend and say what it can do.

```js
import { defineAdapter, GatewayError } from "cli-baton";

export default defineAdapter({
  id: "mycli",                 // lowercase, digits, dashes
  kind: "cli",                 // "cli" or "http"
  capabilities(target) {
    return {
      contextWindow: 128000, maxOutput: 8192,
      structuredOutput: "prompt",       // "native" if the backend enforces a JSON schema itself
      nativeResume: false,              // true if it can continue its own sessions (see below)
      streaming: false, agentMode: false,
      tokenFamily: "generic",           // anthropic | openai | gemini | generic
      cost: { billing: "subscription" },// metered (+ inputPerM/outputPerM) | subscription | free
      quotaScope: "provider"            // one wall cools every target of this provider
    };
  },
  async detect(ctx) {                   // optional: zero-config discovery
    return ctx.env.MYCLI_BIN ? [{ id: "mycli", model: "default", tier: "fast", bin: ctx.env.MYCLI_BIN }] : [];
  },
  async invoke(req, ctx) {
    const r = await ctx.spawn({ bin: req.target.bin, args: ["--print", "--model", req.target.model], stdin: req.prompt, cwd: ctx.workDir });
    if (r.code !== 0) throw new GatewayError(`mycli exited with code ${r.code}: ${r.stderr.slice(-500)}`);
    return { text: r.stdout.trim(), usage: { input: 0, output: 0 } };   // 0 = let the gateway estimate
  },
  parseReset(text, now) {              // optional: your CLI's own reset format
    const m = text.match(/back in (\d+) minutes/);
    return m ? now.getTime() + Number(m[1]) * 60000 : null;            // null = use the core parser
  }
});
```

Register it with `createGateway({ adapters: [myAdapter], config: { targets: { x: { adapter: "mycli", bin: "/usr/local/bin/mycli" } } } })`.

## The contract

| | |
| --- | --- |
| `invoke(req, ctx)` | `req`: `target`, `system`, `messages`, `prompt` (system + messages flattened for CLIs), `schema`, `temperature`, `maxTokens`, `mode`, `cwd`, `native`. Return `{ text, usage, nativeId?, model?, quota? }`. |
| `stream(req, ctx)` | optional async iterable of `{ type: "text", delta }`, ending with `{ type: "result", result }` |
| `classifyError(err, ctx)` | optional; return `{ cls, code, untilMs }` to override the core classifier |
| `parseReset(text, now)` | optional; epoch ms of the reset, or `null` to fall back to the core parser |
| `detect(ctx)` | optional; targets found on this machine. Return `[{ skip: "reason" }]` to explain an absence |
| `health(ctx)` | optional; used by `doctor` |

**Rules:**
- **CLI adapters must spawn through `ctx.spawn`.** It sends stdin, caps output, and kills the
  *whole process tree* on timeout, abort and `gw.close()`, on every OS: POSIX process groups,
  `taskkill /T` on Windows. Spawning directly breaks the no-orphans guarantee, and the conformance
  kit checks for it.
- **HTTP adapters must use `ctx.fetch`**, which carries the call's abort signal and timeout.
- **Throw `GatewayError` with a `code`** when you know what happened (`QUOTA_LIMIT`,
  `AUTH_REQUIRED`, `CLI_NOT_FOUND`, `EMPTY_OUTPUT`, …). Otherwise throw any error with the backend's
  own text, and the core classifier will sort it.
- **Never weaken the user's setup.** Don't add permission or sandbox-bypass flags. In `agent` mode
  the CLI runs with its own permission config, unchanged.
- **Usage:** report real token counts when the backend gives them. Set `usageIsPromptOnly: true` in
  capabilities only if the reported input excludes hidden system prompts. The gateway then uses it
  to calibrate its estimates.

### Native resume

If your CLI can continue its own sessions, set `nativeResume: true`:
- **Continuing:** when `req.native.resumeId` is set, continue that session. `req.prompt` holds only
  the new user turn.
- **Starting:** when `req.native.newId` is set and your CLI can choose session ids, start one under
  that id. Otherwise start a session normally.
- **Either way:** return the id you used as `nativeId`.

## The conformance kit

```js
// test/mycli.test.js  (node --test)
import { runAdapterConformance, createFakeCli } from "cli-baton/testing";
import myAdapter from "../src/mycli.js";

runAdapterConformance({
  adapter: myAdapter,
  target: { bin: "/path/to/mycli-or-a-fake", model: "default" },
  setMode: (mode) => { /* make the next call behave as: ok | quota | auth | transient | garbage | hang */ },
  pids: () => [/* { parent, child } pids your fake spawned, to check for orphans */]
});
```

It registers 10 checks: capabilities are valid · invoke returns text and usage · schema requests
return valid JSON · quota, auth and transient failures each classify correctly and cool the target
(quota resets must parse) · malformed output is reported, not thrown raw · abort stops the call
and the process tree · timeout stops the call · secrets in the environment never appear in errors
or events.

`createFakeCli()` is the scriptable fake the shipped CLI adapters are tested with. It mimics the
argument shapes, output formats and error texts of `claude`, `codex`, `agy` and `gemini`.
`createFakeHttp()` (also from `cli-baton/testing`) does the same for OpenAI-compatible,
Gemini and Ollama endpoints. All 8 shipped adapters pass the kit (`test/conformance.test.js`).
