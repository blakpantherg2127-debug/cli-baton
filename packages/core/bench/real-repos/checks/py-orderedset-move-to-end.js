// Acceptance check for py-orderedset-move-to-end: Python run against the project's pylib, through its public API.
// Nothing is written inside the project (-B: no bytecode files).
const { spawnSync } = require("child_process");
const CODE = "import sys\nsys.path.insert(0, 'pylib')\nfrom gyp.common import OrderedSet\ns = OrderedSet(['a', 'b', 'c'])\ns.move_to_end('a')\nassert list(s) == ['b', 'c', 'a'], list(s)\nprint('ok')\n";
const r = spawnSync(process.platform === "win32" ? "python" : "python3", ["-B", "-c", CODE], { encoding: "utf8" });
process.stdout.write(r.stdout ?? ""); process.stderr.write(r.stderr ?? "");
if (r.error) console.error(r.error.message);
process.exitCode = r.status === 0 ? 0 : 1;
