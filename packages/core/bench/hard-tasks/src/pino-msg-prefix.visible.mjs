// Visible check for pino-msg-prefix: a child logger's msgPrefix goes in front of the message.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const pino = createRequire(process.cwd() + '/')('./pino.js')
const lines = []
const logger = pino({ base: null, timestamp: false }, { write (s) { lines.push(JSON.parse(s)) } })
logger.child({}, { msgPrefix: '[db] ' }).info('connected')
assert.equal(lines[0].msg, '[db] connected')
console.log('ok')
