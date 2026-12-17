// Acceptance check: a Denque is iterable front to back, also after its ring buffer wraps around.
var assert = require('assert');
var Denque = require('../index.js');
var q = new Denque([1, 2, 3]);
assert.strictEqual(typeof q[Symbol.iterator], 'function', 'Denque should be iterable');
assert.deepStrictEqual(Array.from(q), [1, 2, 3]);
var w = new Denque();
for (var i = 0; i < 6; i++) w.push(i);
w.shift(); w.shift(); w.push(6); w.push(7); w.unshift(-1);
assert.deepStrictEqual([...w], w.toArray(), 'iteration should match toArray() after wraparound');
var seen = [];
for (var v of new Denque()) seen.push(v);
assert.deepStrictEqual(seen, [], 'an empty deque iterates nothing');
console.log('ok');
