// Acceptance check: Denque.from(iterable, options) builds a deque in order, and index.d.ts declares it.
var assert = require('assert');
var fs = require('fs');
var path = require('path');
var Denque = require('../index.js');
assert.strictEqual(typeof Denque.from, 'function');
assert.deepStrictEqual(Denque.from([1, 2, 3]).toArray(), [1, 2, 3]);
assert.deepStrictEqual(Denque.from(new Set(['a', 'b'])).toArray(), ['a', 'b']);
function* gen() { yield 4; yield 5; }
var g = Denque.from(gen());
assert.deepStrictEqual(g.toArray(), [4, 5]);
assert.ok(g instanceof Denque);
assert.strictEqual(Denque.from([]).isEmpty(), true);
// The constructor doesn't trim what it starts with, so only what a later push does shows the options arrived.
var capped = Denque.from([1, 2], { capacity: 2 });
capped.push(3);
assert.strictEqual(capped.size(), 2, 'options reach the constructor');
var dts = fs.readFileSync(path.join(__dirname, '..', 'index.d.ts'), 'utf8');
assert.match(dts, /static\s+from\s*(<[^>]*>)?\s*\(\s*iterable\s*:\s*Iterable\s*</, 'index.d.ts declares Denque.from(iterable: Iterable<…>)');
console.log('ok');
