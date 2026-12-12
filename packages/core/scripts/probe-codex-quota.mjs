// Real probe: codex app-server -> account/rateLimits/read (an account read; no model quota used).
import { RpcClient } from "../src/rpc.js";
import { codexBin } from "../src/adapters/codex.js";
import { pidAlive, liveProcessCount } from "../src/process.js";

const rpc = new RpcClient({ bin: codexBin(process.env), args: ["app-server"], jsonrpc: false, label: "codex app-server" });
const pid = rpc.proc.child.pid;
try {
  const init = await rpc.request("initialize", { clientInfo: { name: "cli-baton", version: "0.2.0-dev" } }, { timeoutMs: 30000 });
  rpc.notify("initialized");
  console.log("initialize ->", Object.keys(init ?? {}).join(", "));
  const rl = await rpc.request("account/rateLimits/read", null, { timeoutMs: 30000 });
  const snap = rl.rateLimits ?? rl;
  const w = (x) => x ? `${x.usedPercent}% used, window ${x.windowDurationMins} min, resets ${x.resetsAt ? new Date(x.resetsAt * 1000).toLocaleString() : "?"}` : "n/a";
  console.log("ordinaryUsageAllowed:", rl.ordinaryUsageAllowed, "| plan:", snap.planType);
  console.log("primary:  ", w(snap.primary));
  console.log("secondary:", w(snap.secondary));
  console.log("top-level keys:", Object.keys(rl).join(", "));
} finally {
  await rpc.close();
  console.log(`app-server pid ${pid} alive after close: ${pidAlive(pid)}; tracked processes: ${liveProcessCount()}`);
}
