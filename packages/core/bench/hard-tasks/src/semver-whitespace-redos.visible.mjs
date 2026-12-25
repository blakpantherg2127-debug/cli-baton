// Visible check for semver-whitespace-redos: a range padded with lots of spaces parses quickly.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
const code = `const Range = require(process.cwd() + '/classes/range'); console.log(new Range('1.2.3 ' + ' '.repeat(200000) + ' <1.3.0').range)`
const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 10000 })
assert.equal(r.signal, null, 'took longer than 10 s')
assert.equal(r.stdout.trim(), '1.2.3 <1.3.0', r.stderr)
console.log('ok')
