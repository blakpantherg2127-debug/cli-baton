// Visible check for markdownit-reference-token: with strip_references disabled, a definition leaves a token.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const { default: markdownit } = await import(pathToFileURL(process.cwd() + '/src/index.ts').href)
const md = markdownit()
assert.deepEqual(md.parse('[foo]: /url\n\ntext', {}).filter(t => t.type === 'reference_definition'), [])
md.core.ruler.disable('strip_references')
assert.equal(md.parse('[foo]: /url\n\ntext', {}).filter(t => t.type === 'reference_definition').length, 1)
console.log('ok')
