// Hidden check for py-orderedset-index: the edge cases the goal describes.
const { spawnSync } = require("child_process");
const CODE = "import sys\nsys.path.insert(0, 'pylib')\nfrom gyp.common import OrderedSet\ns = OrderedSet(['a', 'b', 'c', 'd'])\ntry:\n    s.index('zz')\nexcept ValueError:\n    pass\nelse:\n    raise AssertionError('index of a missing key should raise ValueError')\ns.discard('b')\nassert s.index('c') == 1, 'after discard, later keys move up: %r' % s.index('c')\ns.add('b')\nassert s.index('b') == 3, 'a re-added key is at the end: %r' % s.index('b')\nassert OrderedSet([5]).index(5) == 0\nprint('ok')\n";
const r = spawnSync(process.platform === "win32" ? "python" : "python3", ["-B", "-c", CODE], { encoding: "utf8" });
process.stdout.write(r.stdout ?? ""); process.stderr.write(r.stderr ?? "");
if (r.error) console.error(r.error.message);
process.exitCode = r.status === 0 ? 0 : 1;
