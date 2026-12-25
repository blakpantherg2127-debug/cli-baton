// Hidden check for jsyaml-merge-key-leak: `<<` is a merge only as a key tagged !!merge, everywhere else a string.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const y = await import(pathToFileURL(process.cwd() + '/src/index.ts').href)
const { load, YAML11_SCHEMA, CORE_SCHEMA, mergeTag } = y
const schemas = { yaml11: YAML11_SCHEMA, 'core+merge': CORE_SCHEMA.withTags(mergeTag) }
const tests = []
const test = (name, fn) => tests.push([name, fn])
const noSymbols = (v) => {
  if (typeof v === 'symbol') throw new Error('a symbol leaked into the result')
  if (v && typeof v === 'object') {
    if (Object.getOwnPropertySymbols(v).length) throw new Error('a symbol key leaked into the result')
    for (const x of (v instanceof Map || v instanceof Set) ? [...v].flat() : Object.values(v)) noSymbols(x)
  }
}
const same = (src, expected, schema) => { const got = load(src, { schema }); noSymbols(got); assert.deepStrictEqual(got, expected, JSON.stringify(src)) }

for (const [name, schema] of Object.entries(schemas)) {
  test(`${name}: << outside a key is the string "<<"`, () => {
    same('foo: <<\n', { foo: '<<' }, schema)
    same('- <<\n- x\n', ['<<', 'x'], schema)
    same('<<\n', '<<', schema)
    same('a: {b: <<}\n', { a: { b: '<<' } }, schema)
    same('a: [<<, <<]\n', { a: ['<<', '<<'] }, schema)
    same('foo: !!merge\n', { foo: '<<' }, schema)
    same('foo: !!merge <<\n', { foo: '<<' }, schema)
    same('a: &x <<\nb: *x\n', { a: '<<', b: '<<' }, schema)
  })
  test(`${name}: a quoted "<<" key is an ordinary key`, () => {
    same('"<<": {p: 1}\n', { '<<': { p: 1 } }, schema)
    same("'<<': {p: 1}\nq: 2\n", { '<<': { p: 1 }, q: 2 }, schema)
    same('? "<<"\n: x\n', { '<<': 'x' }, schema)
  })
  test(`${name}: << still merges as a key`, () => {
    same('<<: {p: 1}\n', { p: 1 }, schema)
    same('<<: [{a: 1}, {b: 2}]\nc: 3\n', { a: 1, b: 2, c: 3 }, schema)
    same('base: &b {k1: 1, k2: 2}\nderived:\n  <<: *b\n  k2: 3\n', { base: { k1: 1, k2: 2 }, derived: { k1: 1, k2: 3 } }, schema)
    same('!!merge <<: {p: 1}\n', { p: 1 }, schema)
    same('? !!merge\n: {p: 1}\n', { p: 1 }, schema)
    same('<<: {p: 1}\n<<: {q: 2}\n', { p: 1, q: 2 }, schema)
  })
}

test('without the merge tag, << is just a string everywhere', () => {
  same('<<: {p: 1}\n', { '<<': { p: 1 } }, CORE_SCHEMA)
  same('foo: <<\n', { foo: '<<' }, CORE_SCHEMA)
})

test('the internal merge marker is no longer exported', () => {
  assert.ok(!('MERGE_KEY' in y), 'MERGE_KEY is still exported')
})

let bad = 0
for (const [name, fn] of tests) {
  try { await fn(); console.log(`ok   ${name}`) } catch (e) { bad++; console.log(`FAIL ${name}: ${String(e.message).split('\n')[0].slice(0, 300)}`) }
}
console.log(`${tests.length - bad} passed, ${bad} failed`)
process.exitCode = bad ? 1 : 0
