// Hidden check for jsyaml-large-int-roundtrip: every schema, every size, sign and nesting.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const y = await import(pathToFileURL(process.cwd() + '/src/index.ts').href)
const { load, dump } = y
const schemas = { default: undefined, core: y.CORE_SCHEMA, json: y.JSON_SCHEMA, yaml11: y.YAML11_SCHEMA }
const opts = (schema) => (schema ? { schema } : {})
const tests = []
const test = (name, fn) => tests.push([name, fn])

const LARGE = [1e21, 1.5e21, -1e21, 1e100, -1e300, Number.MAX_VALUE, -Number.MAX_VALUE]
for (const [name, schema] of Object.entries(schemas)) {
  test(`${name}: large integers round-trip`, () => {
    for (const v of LARGE) {
      const text = dump(v, opts(schema))
      assert.ok(!/!!int|tag:yaml\.org,2002:int/.test(text), `${v} dumped with an int tag: ${text}`)
      assert.strictEqual(load(text, opts(schema)), v, `${v} -> ${JSON.stringify(text)}`)
    }
  })
  test(`${name}: large integers inside collections round-trip`, () => {
    const doc = { a: [1e21, 2, -1e22], b: { c: Number.MAX_VALUE } }
    assert.deepStrictEqual(load(dump(doc, opts(schema)), opts(schema)), doc)
  })
  test(`${name}: integers below 1e21 still dump as plain integers`, () => {
    for (const v of [0, 7, -42, 2 ** 53, 1e20, -1e20, 999999999999999900000]) {
      const text = dump(v, opts(schema)).trim()
      assert.match(text, /^-?[0-9]+$/, `${v} dumped as ${text}`)
      assert.strictEqual(load(text, opts(schema)), v)
    }
  })
  test(`${name}: fractions and -0 are unchanged`, () => {
    for (const v of [1.5, -0.25, 3.0e-10]) assert.strictEqual(load(dump(v, opts(schema)), opts(schema)), v)
    assert.ok(Object.is(load(dump(-0, opts(schema)), opts(schema)), -0))
  })
  test(`${name}: an explicit !!int with exponent text is still rejected`, () => {
    assert.throws(() => load('!!int 1e+21', opts(schema)))
  })
}

let bad = 0
for (const [name, fn] of tests) {
  try { await fn(); console.log(`ok   ${name}`) } catch (e) { bad++; console.log(`FAIL ${name}: ${String(e.message).split('\n')[0].slice(0, 300)}`) }
}
console.log(`${tests.length - bad} passed, ${bad} failed`)
process.exitCode = bad ? 1 : 0
