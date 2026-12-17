// Hidden check for py-orderedset-move-to-end: the edge cases the goal describes.
const { spawnSync } = require("child_process");
const CODE = "import sys\nsys.path.insert(0, 'pylib')\nfrom gyp.common import OrderedSet\ns = OrderedSet(['a', 'b', 'c'])\ns.move_to_end('c', last=False)\nassert list(s) == ['c', 'a', 'b'], 'last=False moves to the front: %r' % list(s)\nassert list(reversed(s)) == ['b', 'a', 'c'], 'the links both ways are kept: %r' % list(reversed(s))\ns.move_to_end('b')\nassert list(s) == ['c', 'a', 'b'], 'moving the last key to the end changes nothing: %r' % list(s)\ntry:\n    s.move_to_end('zz')\nexcept KeyError:\n    pass\nelse:\n    raise AssertionError('moving a missing key should raise KeyError')\none = OrderedSet([1]); one.move_to_end(1, last=False)\nassert list(one) == [1] and len(one) == 1\nassert len(s) == 3 and 'a' in s\nprint('ok')\n";
const r = spawnSync(process.platform === "win32" ? "python" : "python3", ["-B", "-c", CODE], { encoding: "utf8" });
process.stdout.write(r.stdout ?? ""); process.stderr.write(r.stderr ?? "");
if (r.error) console.error(r.error.message);
process.exitCode = r.status === 0 ? 0 : 1;
