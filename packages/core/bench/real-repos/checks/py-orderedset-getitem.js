// Acceptance check for py-orderedset-getitem: Python run against the project's pylib, through its public API.
// Nothing is written inside the project (-B: no bytecode files).
const { spawnSync } = require("child_process");
const CODE = "import sys\nsys.path.insert(0, 'pylib')\nfrom gyp.common import OrderedSet\ns = OrderedSet(['a', 'b', 'c'])\nassert s[0] == 'a', s[0]\nassert s[2] == 'c', s[2]\nprint('ok')\n";
const r = spawnSync(process.platform === "win32" ? "python" : "python3", ["-B", "-c", CODE], { encoding: "utf8" });
process.stdout.write(r.stdout ?? ""); process.stderr.write(r.stderr ?? "");
if (r.error) console.error(r.error.message);
process.exitCode = r.status === 0 ? 0 : 1;
