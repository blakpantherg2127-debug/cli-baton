// Visible check for jsyaml-large-int-roundtrip: 1e21 survives dump and load with the default schema.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const { load, dump } = await import(pathToFileURL(process.cwd() + '/src/index.ts').href)
assert.strictEqual(load(dump(1e21)), 1e21)
console.log('ok')
