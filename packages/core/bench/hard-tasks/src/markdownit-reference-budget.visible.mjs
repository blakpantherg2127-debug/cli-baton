// Visible check for markdownit-reference-budget: a reference link to a huge URL can't be expanded without limit.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const { default: markdownit } = await import(pathToFileURL(process.cwd() + '/src/index.ts').href)
const url = '/' + 'u'.repeat(59999)
const html = markdownit().render(`[a]: ${url}\n\n[a] [a] [a]`)
assert.equal(html.split('<a href').length - 1, 1)
console.log('ok')
