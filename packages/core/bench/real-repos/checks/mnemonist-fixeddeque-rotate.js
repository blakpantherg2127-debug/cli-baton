// Acceptance check: FixedDeque#rotate(n) moves n items from the back to the front (negative: front to back).
var assert = require('assert');
var FixedDeque = require('../fixed-deque.js');
function make(items, cap) { var d = new FixedDeque(Array, cap); items.forEach(function (x) { d.push(x); }); return d; }
var d = make([1, 2, 3, 4, 5], 5);
assert.strictEqual(typeof d.rotate, 'function');
d.rotate(2);
assert.deepStrictEqual(d.toArray(), [4, 5, 1, 2, 3]);
d.rotate(-3);
assert.deepStrictEqual(d.toArray(), [2, 3, 4, 5, 1]);
var p = make([1, 2, 3], 5);
p.rotate(7); // 7 % 3 = 1
assert.deepStrictEqual(p.toArray(), [3, 1, 2], 'works when the deque is not full');
assert.strictEqual(p.size, 3);
var e = new FixedDeque(Array, 3); e.rotate(1);
assert.deepStrictEqual(e.toArray(), []);
console.log('ok');
