// Visible check for pino-level-comparison: levelComparison 'DESC' flips isLevelEnabled for custom levels.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const pino = createRequire(process.cwd() + '/')('./pino.js')
const logger = pino({ levelComparison: 'DESC', customLevels: { low: 50, high: 10 }, useOnlyCustomLevels: true, level: 'low' }, { write () {} })
assert.equal(logger.isLevelEnabled('high'), true)
console.log('ok')
