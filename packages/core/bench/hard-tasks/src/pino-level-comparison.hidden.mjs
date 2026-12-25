// Hidden check for pino-level-comparison: every form of the option, validation, children and the types.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
const req = createRequire(process.cwd() + '/')
const pino = req('./pino.js')
const sink = () => ({ write () {} })
const tests = []
const test = (name, fn) => tests.push([name, fn])

test('default (and "ASC") keeps the usual order', () => {
  for (const opts of [{}, { levelComparison: 'ASC' }]) {
    const l = pino({ level: 'warn', ...opts }, sink())
    assert.equal(l.isLevelEnabled('error'), true)
    assert.equal(l.isLevelEnabled('warn'), true)
    assert.equal(l.isLevelEnabled('info'), false)
  }
})

test('"DESC" treats lower numbers as more important', () => {
  const l = pino({ levelComparison: 'DESC', customLevels: { critical: 10, normal: 20, chatty: 30 }, useOnlyCustomLevels: true, level: 'normal' }, sink())
  assert.equal(l.isLevelEnabled('critical'), true)
  assert.equal(l.isLevelEnabled('normal'), true)
  assert.equal(l.isLevelEnabled('chatty'), false)
  l.level = 'critical'
  assert.equal(l.isLevelEnabled('normal'), false)
  l.level = 'chatty'
  assert.equal(l.isLevelEnabled('chatty'), true)
})

test('a function decides, called with (current, expected) level values', () => {
  const calls = []
  const l = pino({ level: 'info', levelComparison: (current, expected) => { calls.push([current, expected]); return current === expected } }, sink())
  assert.equal(l.isLevelEnabled('info'), true)
  assert.equal(l.isLevelEnabled('error'), false)
  assert.deepEqual(calls.slice(-2), [[30, 30], [50, 30]])
})

test('an unknown level is never enabled, whatever the comparison says', () => {
  for (const levelComparison of ['ASC', 'DESC', () => true]) {
    const l = pino({ levelComparison }, sink())
    assert.equal(l.isLevelEnabled('nope'), false)
  }
})

test('children use the parent\'s comparison', () => {
  const l = pino({ levelComparison: 'DESC', customLevels: { a: 1, b: 2 }, useOnlyCustomLevels: true, level: 'a' }, sink())
  const c = l.child({ x: 1 })
  assert.equal(c.isLevelEnabled('a'), true)
  assert.equal(c.isLevelEnabled('b'), false)
  const g = c.child({ y: 2 }, { level: 'b' })
  assert.equal(g.isLevelEnabled('b'), true)
})

test('anything else is rejected with a clear error', () => {
  for (const bad of ['asc', 'desc', 'UP', 1, {}, null]) {
    assert.throws(() => pino({ levelComparison: bad }, sink()), (e) => e instanceof Error && /Levels comparison should be one of "ASC", "DESC" or "function" type/.test(e.message), String(bad))
  }
})

test('pino.d.ts accepts the option and rejects other values', () => {
  const dir = mkdtempSync(join(process.cwd(), '.hidden-types-'))
  try {
    writeFileSync(join(dir, 'use.ts'), [
      "import pino from '../pino'",
      "pino({ levelComparison: 'ASC' })",
      "pino({ levelComparison: 'DESC' })",
      'pino({ levelComparison: (current: number, expected: number) => current >= expected })',
      '// @ts-expect-error',
      "pino({ levelComparison: 'UP' })",
      '// @ts-expect-error',
      'pino({ levelComparison: (current: number, expected: number) => "yes" })',
      ''
    ].join('\n'))
    const tsc = req.resolve('typescript/bin/tsc')
    const r = spawnSync(process.execPath, [tsc, '--noEmit', '--strict', '--esModuleInterop', '--skipLibCheck', '--module', 'commonjs', '--target', 'es2020', join(dir, 'use.ts')], { encoding: 'utf8' })
    assert.equal(r.status, 0, (r.stdout + r.stderr).split('\n').slice(0, 4).join(' | '))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

let bad = 0
for (const [name, fn] of tests) {
  try { await fn(); console.log(`ok   ${name}`) } catch (e) { bad++; console.log(`FAIL ${name}: ${String(e.message).split('\n')[0].slice(0, 300)}`) }
}
console.log(`${tests.length - bad} passed, ${bad} failed`)
process.exitCode = bad ? 1 : 0
