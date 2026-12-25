// Hidden check for semver-whitespace-redos: fast on huge whitespace everywhere, normalized results, safe regexes exported.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
const tests = []
const test = (name, fn) => tests.push([name, fn])
// Each scenario runs in its own process with a time limit: input that triggers slow regexes would take minutes.
const run = (body, limit = 10000) => {
  const r = spawnSync(process.execPath, ['-e', `const R = (m) => require(process.cwd() + '/' + m); const s = (n) => ' '.repeat(n);\n${body}`], { encoding: 'utf8', timeout: limit, maxBuffer: 64 << 20 })
  assert.equal(r.signal, null, `took longer than ${limit / 1000} s`)
  assert.equal(r.status, 0, (r.stderr || r.stdout).split('\n').slice(0, 3).join(' | '))
  return JSON.parse(r.stdout)
}

test('ranges with huge whitespace are fast through every range function', () => {
  const out = run(`
    const r = '1.2.3 ' + s(500000) + ' <1.3.0'
    console.log(JSON.stringify([
      new (R('classes/range'))(r).range, R('ranges/valid')(r), R('ranges/min-version')(r).version,
      R('ranges/min-satisfying')(['1.2.3', '1.2.9'], r), R('ranges/max-satisfying')(['1.2.3', '1.2.9'], r),
      R('functions/satisfies')('1.2.3', r), R('functions/satisfies')('1.2.5', r)
    ]))`)
  assert.deepEqual(out, ['1.2.3 <1.3.0', '1.2.3 <1.3.0', '1.2.3', '1.2.3', '1.2.3', true, false])
})

test('whitespace around || and inside operators is normalized and fast', () => {
  const out = run(`
    const Range = R('classes/range')
    console.log(JSON.stringify([
      new Range(s(100000) + '1.x' + s(100000) + '||' + s(100000) + '>=2.0.0' + s(100000) + '<3' + s(100000)).range,
      new Range('~' + s(100000) + '1.2.3').range,
      new Range('^' + s(100000) + '1.2.3').range,
      new Range('1.2.3' + s(100000) + '-' + s(100000) + '2.3.4').range,
      new Range('>=' + s(100000) + '1.2.3').range
    ]))`)
  assert.deepEqual(out, ['>=1.0.0 <2.0.0-0||>=2.0.0 <3.0.0-0', '>=1.2.3 <1.3.0-0', '>=1.2.3 <2.0.0-0', '>=1.2.3 <=2.3.4', '>=1.2.3'])
})

test('range.raw and the error message use the normalized string', () => {
  const out = run(`
    const Range = R('classes/range')
    let msg = null
    try { new Range('  not   a\\t\\trange  ', { loose: true }) } catch (e) { msg = e.message }
    console.log(JSON.stringify([new Range('  1.2.3 \\t  <1.3.0  ').raw, msg]))`)
  assert.deepEqual(out, ['1.2.3 <1.3.0', 'Invalid SemVer Range: not a range'])
})

test('comparators trim and collapse whitespace, also when huge', () => {
  const out = run(`
    const C = R('classes/comparator')
    console.log(JSON.stringify([new C('  >=1.2.3  ').value, new C(s(500000) + '<' + s(500000) + '1.2.3' + s(500000)).value, new C('<  2.0.0').test(R('classes/semver') ? '1.9.9' : '')]))`)
  assert.deepEqual(out, ['>=1.2.3', '<1.2.3', true])
})

test('versions: padding is trimmed, too long still throws, and it is fast', () => {
  const out = run(`
    const SemVer = R('classes/semver')
    let threw = false
    try { new SemVer(s(500000) + '1.2.3' + s(500000)) } catch (e) { threw = e instanceof TypeError }
    console.log(JSON.stringify([new SemVer(s(100) + '1.2.3' + s(100)).version, threw, R('functions/coerce')(s(100000) + 'v1.2' + s(100000)).version]))`)
  assert.deepEqual(out, ['1.2.3', true, '1.2.0'])
})

test('internal/re keeps re for users and adds safeRe without greedy whitespace', () => {
  const req = createRequire(process.cwd() + '/')
  const m = req('./internal/re.js')
  assert.ok(Array.isArray(m.safeRe) && m.safeRe.length === m.re.length, 'safeRe has one regex per token')
  assert.ok(m.re.some(r => /\\s\*|\\s\+/.test(r.source)), 're is unchanged for userland')
  for (const r of m.safeRe) assert.ok(!/\\s\*|\\s\+/.test(r.source), `greedy whitespace in ${r.source}`)
  const semver = req('./index.js')
  assert.equal(semver.re, m.re)
})

let bad = 0
for (const [name, fn] of tests) {
  try { await fn(); console.log(`ok   ${name}`) } catch (e) { bad++; console.log(`FAIL ${name}: ${String(e.message).split('\n')[0].slice(0, 300)}`) }
}
console.log(`${tests.length - bad} passed, ${bad} failed`)
process.exitCode = bad ? 1 : 0
