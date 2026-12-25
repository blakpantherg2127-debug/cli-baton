// Hidden check for markdownit-keep-unicode-space: every block the request names, ASCII trimming kept, helper exported.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const { default: markdownit } = await import(pathToFileURL(process.cwd() + '/index.mjs').href)
const md = markdownit()
const tests = []
const test = (name, fn) => tests.push([name, fn])
const SPACES = ['\u3000', '\u00a0', '\u2003', '\u2009']

test('ATX headings keep non-ASCII spaces, also before a closing sequence', () => {
  for (const sp of SPACES) {
    assert.equal(md.render(`# ${sp}title${sp}  `), `<h1>${sp}title${sp}</h1>\n`, JSON.stringify(sp))
    assert.equal(md.render(`## ${sp}title${sp} ##`), `<h2>${sp}title${sp}</h2>\n`, JSON.stringify(sp))
  }
})

test('setext headings keep them, one line or several', () => {
  for (const sp of SPACES) {
    assert.equal(md.render(`  ${sp}title${sp}  \n===`), `<h1>${sp}title${sp}</h1>\n`, JSON.stringify(sp))
    assert.equal(md.render(`${sp}a\nb${sp}\n---`), `<h2>${sp}a\nb${sp}</h2>\n`, JSON.stringify(sp))
  }
})

test('paragraphs keep them, also inside blockquotes and lists', () => {
  for (const sp of SPACES) {
    assert.equal(md.render(`  ${sp}text${sp}  `), `<p>${sp}text${sp}</p>\n`, JSON.stringify(sp))
    assert.equal(md.render(`> ${sp}quoted${sp}`), `<blockquote>\n<p>${sp}quoted${sp}</p>\n</blockquote>\n`)
    assert.equal(md.render(`- ${sp}item${sp}\n\n  ${sp}more${sp}`), `<ul>\n<li>\n<p>${sp}item${sp}</p>\n<p>${sp}more${sp}</p>\n</li>\n</ul>\n`)
  }
})

test('ASCII spaces, tabs and line breaks are still trimmed', () => {
  assert.equal(md.render('   foo   '), '<p>foo</p>\n')
  assert.equal(md.render('foo\t'), '<p>foo</p>\n')
  assert.equal(md.render('#   foo   '), '<h1>foo</h1>\n')
  assert.equal(md.render('  foo \nbar \n==='), '<h1>foo\nbar</h1>\n')
  assert.equal(md.render('foo \nbar '), '<p>foo\nbar</p>\n')
})

test('the inline token content keeps them', () => {
  const tokens = md.parse('\u3000a\u3000\n\n# \u3000b\u3000\n\n\u3000c\u3000\n---', {})
  assert.deepEqual(tokens.filter(t => t.type === 'inline').map(t => t.content), ['\u3000a\u3000', '\u3000b\u3000', '\u3000c\u3000'])
})

test('the helper is exported as utils.asciiTrim', () => {
  assert.equal(typeof md.utils.asciiTrim, 'function')
  assert.equal(md.utils.asciiTrim(' \t\r\n\u3000x\u00a0 \n'), '\u3000x\u00a0')
  assert.equal(md.utils.asciiTrim('  '), '')
  assert.equal(md.utils.asciiTrim(''), '')
})

let bad = 0
for (const [name, fn] of tests) {
  try { await fn(); console.log(`ok   ${name}`) } catch (e) { bad++; console.log(`FAIL ${name}: ${String(e.message).split('\n')[0].slice(0, 300)}`) }
}
console.log(`${tests.length - bad} passed, ${bad} failed`)
process.exitCode = bad ? 1 : 0
