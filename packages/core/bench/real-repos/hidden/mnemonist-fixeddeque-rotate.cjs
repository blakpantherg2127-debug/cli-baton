// Hidden check: rotate() backwards on a deque that isn't full.
var assert = require('assert');
var path = require('path');
var FixedDeque = require(path.resolve('fixed-deque.js'));
function make(items, cap) { var d = new FixedDeque(Array, cap); items.forEach(function (x) { d.push(x); }); return d; }
var p = make([1, 2, 3], 5);
p.rotate(-1);
assert.deepStrictEqual(p.toArray(), [2, 3, 1]);
var q = make([1, 2, 3, 4], 9);
q.rotate(-6); // -6 ≡ 2 (mod 4)
assert.deepStrictEqual(q.toArray(), [3, 4, 1, 2]);
q.rotate(0);
assert.deepStrictEqual(q.toArray(), [3, 4, 1, 2]);
console.log('ok');
