// CI: start a real cli-baton server (backed by an in-process fake) and drive it with the
// Python client in clients/python. Exits non-zero on any failure.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createGateway, GatewayError } from "../src/index.js";
import { serve } from "../src/server.js";
import { fakeAdapter } from "../src/testing/index.js";

const ok = fakeAdapter({ id: "py", respond: (req) => (req.schema ? '{"n":42}' : `hello ${req.messages.at(-1).content}`) });
const down = fakeAdapter({ id: "down", respond: () => { throw new GatewayError("usage limit, resets in 1h", { code: "QUOTA_LIMIT" }); } });
const gw = await createGateway({ config: { targets: { p: { adapter: "py" }, d: { adapter: "down" } }, aliases: { best: ["d", "p"], dead: ["d"] } }, adapters: [ok, down], detect: false, stateDir: false, sharedStateDir: false, env: {} });
const token = "python-e2e-token-0123456789";
const s = await serve({ gateway: gw, token, port: 0 });
const code = `
import sys
sys.path.insert(0, sys.argv[1])
from cli_baton import Gateway, GatewayError
gw = Gateway(base_url=sys.argv[2], token=sys.argv[3])
assert "best" in gw.models()
r = gw.run("best", "world", session_id="py")
assert r.text == "hello world" and r.target == "p", r
assert r.attempts[0]["code"] == "QUOTA_LIMIT"
assert gw.run("best", "x", schema={"type": "object"}).data == {"n": 42}
assert "".join(gw.stream("best", "stream")) == "hello stream"
assert len(gw.session("py")["turns"]) == 2
try:
    gw.run("dead", "x"); raise SystemExit("expected an error")
except GatewayError as e:
    assert e.status == 503 and e.code == "ALL_TARGETS_COOLING" and e.hint, e
print("python client e2e: ok")
`;
const py = process.platform === "win32" ? "python" : "python3";
// Async spawn: the server lives in this process, so blocking the event loop would deadlock.
const child = spawn(py, ["-I", "-c", code, fileURLToPath(new URL("../../../clients/python", import.meta.url)), s.url, token], { stdio: ["ignore", "inherit", "inherit"], windowsHide: true });
const timer = setTimeout(() => { console.error("python client e2e: timed out"); child.kill(); }, 120000);
const status = await new Promise((res) => child.on("close", res));
clearTimeout(timer);
await s.close(); await gw.close();
process.exit(status ?? 1);
