// Hidden check: at() on a deque that isn't full.
var assert = require('assert');
var path = require('path');
var FixedDeque = require(path.resolve('fixed-deque.js'));
var d = new FixedDeque(Array, 8);
d.push('a'); d.push('b'); d.push('c');
assert.strictEqual(d.at(-1), 'c');
assert.strictEqual(d.at(-3), 'a');
assert.strictEqual(d.at(-4), undefined);
assert.strictEqual(d.at(2), 'c');
d.shift(); d.unshift('z');
assert.strictEqual(d.at(0), 'z');
assert.strictEqual(d.at(-2), 'b');
console.log('ok');
