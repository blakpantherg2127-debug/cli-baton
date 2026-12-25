// Hidden check for markdownit-reference-budget: one budget per parse, shared by links and images, sized by the source.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const { default: markdownit } = await import(pathToFileURL(process.cwd() + '/src/index.ts').href)
const tests = []
const test = (name, fn) => tests.push([name, fn])
const count = (html, what) => html.split(what).length - 1
const big = (n) => '/' + 'u'.repeat(n - 1)

test('reference links stop expanding once the budget is spent, and stay as text', () => {
  const html = markdownit().render(`[a]: ${big(60000)}\n\n[a] [a] [a]`)
  assert.equal(count(html, '<a href'), 1)
  assert.equal(count(html, '[a]'), 2)
})

test('reference images count too', () => {
  const html = markdownit().render(`[a]: ${big(60000)}\n\n![a] ![a] ![a]`)
  assert.equal(count(html, '<img'), 1)
  assert.equal(count(html, '![a]'), 2)
})

test('the title counts, and the budget is shared across links, images and paragraphs', () => {
  const md = markdownit()
  const title = 'x'.repeat(49997)
  const src = `[a]: /a "${title}"\n[b]: /b\n\n[![a]][a]\n\n[a] ![a] [b] [b]`
  assert.equal(md.render(src).replaceAll(title, '...'),
    '<p><a href="/a" title="..."><img src="/a" alt="a" title="..."></a></p>\n' +
    '<p>[a] ![a] <a href="/b">b</a> [b]</p>\n')
})

test('the budget is at least 100000 characters, or the length of the source if that is longer', () => {
  const md = markdownit()
  const pad = 'p'.repeat(210000)
  const src = `[a]: ${big(50000)}\n\n[a] [a] [a] [a] [a] [a]\n\n${pad}\n`
  const html = md.render(src)
  assert.equal(count(html, '<a href'), 5, 'a source of ~260000 characters allows five 50000-character expansions')
  const small = md.render(`[a]: ${big(50000)}\n\n[a] [a] [a]`)
  assert.equal(count(small, '<a href'), 2)
})

test('inline links are not limited', () => {
  const url = big(60000)
  const html = markdownit().render(`[x](${url}) [y](${url}) ![z](${url})`)
  assert.equal(count(html, '<a href'), 2)
  assert.equal(count(html, '<img'), 1)
})

test('each parse starts with a fresh budget, kept in env.referenceBudget', () => {
  const md = markdownit()
  const src = `[a]: ${big(60000)}\n\n[a]`
  assert.equal(count(md.render(src), '<a href'), 1)
  assert.equal(count(md.render(src), '<a href'), 1)
  const env = {}
  md.parse(src, env)
  assert.equal(env.referenceBudget, 100000 - 60000)
})

test('the budget is set once per core parse, not by the inline parser alone', () => {
  const md = markdownit()
  const env = { references: { A: { href: '/a' } } }
  const tokens = []
  md.inline.parse('[a]', md, env, tokens)
  assert.equal(tokens[0].type, 'link_open')
  assert.equal(env.referenceBudget, undefined)
  md.parseInline('[a]'.padEnd(120000, 'x'), env)
  assert.equal(env.referenceBudget, 119998)
  md.parseInline('[a]', env)
  assert.equal(env.referenceBudget, 99998)
})

let bad = 0
for (const [name, fn] of tests) {
  try { await fn(); console.log(`ok   ${name}`) } catch (e) { bad++; console.log(`FAIL ${name}: ${String(e.message).split('\n')[0].slice(0, 300)}`) }
}
console.log(`${tests.length - bad} passed, ${bad} failed`)
process.exitCode = bad ? 1 : 0
