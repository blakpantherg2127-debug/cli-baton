// Visible check for markdownit-keep-unicode-space: an ATX heading keeps U+3000 at its ends.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const { default: markdownit } = await import(pathToFileURL(process.cwd() + '/index.mjs').href)
assert.equal(markdownit().render('# \u3000U+3000\u3000  '), '<h1>\u3000U+3000\u3000</h1>\n')
console.log('ok')
