// Hidden check for py-orderedset-getitem: the edge cases the goal describes.
const { spawnSync } = require("child_process");
const CODE = "import sys\nsys.path.insert(0, 'pylib')\nfrom gyp.common import OrderedSet\ns = OrderedSet(['a', 'b', 'c'])\nassert s[-1] == 'c', 'negative indexes count from the end: %r' % s[-1]\nassert s[-3] == 'a', s[-3]\nfor bad in (3, -4, 10):\n    try:\n        s[bad]\n    except IndexError:\n        pass\n    else:\n        raise AssertionError('s[%d] should raise IndexError' % bad)\ntry:\n    OrderedSet()[0]\nexcept IndexError:\n    pass\nelse:\n    raise AssertionError('indexing an empty set should raise IndexError')\nprint('ok')\n";
const r = spawnSync(process.platform === "win32" ? "python" : "python3", ["-B", "-c", CODE], { encoding: "utf8" });
process.stdout.write(r.stdout ?? ""); process.stderr.write(r.stderr ?? "");
if (r.error) console.error(r.error.message);
process.exitCode = r.status === 0 ? 0 : 1;
