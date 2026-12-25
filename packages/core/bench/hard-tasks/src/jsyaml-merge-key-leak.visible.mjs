// Visible check for jsyaml-merge-key-leak: `<<` as a mapping value loads as the string '<<'.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const { load, YAML11_SCHEMA } = await import(pathToFileURL(process.cwd() + '/src/index.ts').href)
assert.deepStrictEqual(load('foo: <<\n', { schema: YAML11_SCHEMA }), { foo: '<<' })
console.log('ok')
