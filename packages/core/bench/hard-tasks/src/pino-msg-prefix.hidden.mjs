// Hidden check for pino-msg-prefix: root and child prefixes, both call forms, formatting, no message, types.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
const req = createRequire(process.cwd() + '/')
const pino = req('./pino.js')
const tests = []
const test = (name, fn) => tests.push([name, fn])
const make = (opts = {}) => {
  const lines = []
  const logger = pino({ base: null, timestamp: false, ...opts }, { write (s) { lines.push(JSON.parse(s)) } })
  return { logger, lines }
}

test('root logger option', () => {
  const { logger, lines } = make({ msgPrefix: 'A: ' })
  logger.info('hello')
  logger.warn({ id: 1 }, 'with object')
  assert.deepEqual(lines.map(l => l.msg), ['A: hello', 'A: with object'])
  assert.equal(lines[1].id, 1)
})

test('child prefixes add to the parent\'s, in order', () => {
  const { logger, lines } = make({ msgPrefix: 'root ' })
  const a = logger.child({ a: 1 }, { msgPrefix: 'a ' })
  const b = a.child({ b: 2 }, { msgPrefix: 'b ' })
  const c = b.child({ c: 3 })
  b.info('one'); c.info('two'); a.info('three'); logger.info('four')
  assert.deepEqual(lines.map(l => l.msg), ['root a b one', 'root a b two', 'root a three', 'root four'])
  const { logger: plain, lines: pl } = make()
  plain.child({}, { msgPrefix: 'x ' }).child({}, { msgPrefix: 'y ' }).info('z')
  assert.equal(pl[0].msg, 'x y z')
})

test('format placeholders still work after the prefix', () => {
  const { logger, lines } = make({ msgPrefix: '[p] ' })
  logger.info('%s has %d items', 'cart', 3)
  logger.info({ k: true }, 'value %j', { a: 1 })
  assert.deepEqual(lines.map(l => l.msg), ['[p] cart has 3 items', '[p] value {"a":1}'])
})

test('no message means no prefix', () => {
  const { logger, lines } = make({ msgPrefix: '[p] ' })
  logger.info({ only: 'object' })
  logger.info({ x: 1 }, null)
  assert.equal(lines[0].msg, undefined)
  assert.equal(lines[1].msg, null)
  assert.equal(lines[0].only, 'object')
})

test('every level method uses it, and a custom messageKey', () => {
  const { logger, lines } = make({ level: 'trace', msgPrefix: 'P ', messageKey: 'message' })
  for (const m of ['trace', 'debug', 'info', 'warn', 'error', 'fatal']) logger[m](m)
  assert.deepEqual(lines.map(l => l.message), ['P trace', 'P debug', 'P info', 'P warn', 'P error', 'P fatal'])
})

test('pino.d.ts accepts msgPrefix on the logger and on children', () => {
  const dir = mkdtempSync(join(process.cwd(), '.hidden-types-'))
  try {
    writeFileSync(join(dir, 'use.ts'), [
      "import pino from '../pino'",
      "const logger = pino({ msgPrefix: 'root ' })",
      "logger.child({}, { msgPrefix: 'child ' }).info('x')",
      '// @ts-expect-error',
      'pino({ msgPrefix: 42 })',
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
