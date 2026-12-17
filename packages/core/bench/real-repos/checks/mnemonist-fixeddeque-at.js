// Acceptance check: FixedDeque#at(index) works like Array#at, negative indexes from the back.
var assert = require('assert');
var FixedDeque = require('../fixed-deque.js');
var d = new FixedDeque(Array, 4);
d.push(1); d.push(2); d.push(3); d.shift(); d.push(4); d.push(5);
// d is [2, 3, 4, 5], wrapped around
assert.strictEqual(typeof d.at, 'function');
assert.strictEqual(d.at(0), 2);
assert.strictEqual(d.at(3), 5);
assert.strictEqual(d.at(-1), 5);
assert.strictEqual(d.at(-4), 2);
assert.strictEqual(d.at(4), undefined);
assert.strictEqual(d.at(-5), undefined);
assert.strictEqual(new FixedDeque(Array, 2).at(0), undefined);
console.log('ok');
