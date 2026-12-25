// Hidden check for markdownit-reference-token: the token's fields, every preset, and unchanged rendering.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const { default: markdownit } = await import(pathToFileURL(process.cwd() + '/src/index.ts').href)
const tests = []
const test = (name, fn) => tests.push([name, fn])
const refs = (md, src, env = {}) => md.parse(src, env).filter(t => t.type === 'reference_definition')
const keeping = (...a) => { const md = markdownit(...a); md.core.ruler.disable('strip_references'); return md }

test('stripped by default in every preset', () => {
  for (const preset of ['default', 'commonmark']) {
    assert.deepEqual(refs(markdownit(preset), '[foo]: /url\n\n[bar]: /b "t"\ntext'), [], preset)
  }
  const zero = markdownit('zero').enable('reference')
  assert.deepEqual(refs(zero, '[foo]: /url\n\ntext'), [], 'zero with reference enabled')
})

test('the core rule sits after block and before inline', () => {
  const names = markdownit().core.ruler.__rules__.map(r => r.name)
  const i = names.indexOf('strip_references')
  assert.ok(i > names.indexOf('block') && i < names.indexOf('inline'), names.join(','))
})

test('a kept token has type, map, hidden, nesting, block position and normalized label', () => {
  const md = keeping()
  const env = {}
  const tokens = md.parse('para\n\n[Foo  BAR]: /url\n"title"\n\nmore', env)
  const i = tokens.findIndex(t => t.type === 'reference_definition')
  assert.ok(i > 0)
  const t = tokens[i]
  assert.equal(t.nesting, 0)
  assert.equal(t.hidden, true)
  assert.deepEqual(t.map, [2, 4])
  assert.equal(t.meta.label, 'FOO BAR')
  assert.equal(tokens[i - 1].type, 'paragraph_close')
  assert.equal(tokens[i + 1].type, 'paragraph_open')
  assert.deepEqual(env.references['FOO BAR'], { title: 'title', href: '/url' })
})

test('one token per definition, duplicates included, first definition wins', () => {
  const md = keeping()
  const env = {}
  const tokens = refs(md, '[a]: /one\n[A]: /two\n[b]: /three\n', env)
  assert.deepEqual(tokens.map(t => t.meta.label), ['A', 'A', 'B'])
  assert.deepEqual(tokens.map(t => t.map), [[0, 1], [1, 2], [2, 3]])
  assert.equal(env.references.A.href, '/one')
})

test('commonmark and zero presets can keep the tokens too', () => {
  assert.equal(refs(keeping('commonmark'), '[x]: /y\n').length, 1)
  const zero = markdownit('zero').enable('reference')
  zero.core.ruler.disable('strip_references')
  assert.equal(refs(zero, '[x]: /y\n').length, 1)
})

const DOCS = [
  '- [foo]: /url',
  '> [foo]: /url',
  '> [foo]: /url\n> bar',
  '- [foo]: /url\n\n  > bar',
  '[foo]: /url\n\n# Head\n\n[foo]',
  '1. [a]: /a\n2. text [a]\n',
  '- x\n\n  [r]: /r\n- y [r]\n',
  '> > [q]: /q\n> > quoted [q]\n',
  'text\n\n[foo]: /url\n[bar]: /bar\n\n- [foo]\n- [bar]\n',
  '* [ref]: /x "t"\n  * nested [ref]\n'
]
test('rendering is the same with the tokens kept', () => {
  for (const preset of ['default', 'commonmark']) {
    const plain = markdownit(preset), kept = keeping(preset)
    for (const doc of DOCS) assert.equal(kept.render(doc), plain.render(doc), `${preset}: ${JSON.stringify(doc)}`)
  }
})
test('renderer output for the known edge cases', () => {
  const md = keeping()
  assert.equal(md.render('- [foo]: /url'), '<ul>\n<li></li>\n</ul>\n')
  assert.equal(md.render('> [foo]: /url'), '<blockquote></blockquote>\n')
  assert.equal(md.render('> [foo]: /url\n> bar'), '<blockquote>\n<p>bar</p>\n</blockquote>\n')
})

let bad = 0
for (const [name, fn] of tests) {
  try { await fn(); console.log(`ok   ${name}`) } catch (e) { bad++; console.log(`FAIL ${name}: ${String(e.message).split('\n')[0].slice(0, 300)}`) }
}
console.log(`${tests.length - bad} passed, ${bad} failed`)
process.exitCode = bad ? 1 : 0
