// Hidden check: a value that was shifted out (but still sits in the buffer) is not found.
var assert = require('assert');
var path = require('path');
var FixedDeque = require(path.resolve('fixed-deque.js'));
var d = new FixedDeque(Array, 4);
d.push(1); d.push(2); d.push(3); d.shift();
// d is [2, 3]; 1 is gone, though the buffer still holds it
assert.strictEqual(d.indexOf(1), -1);
assert.strictEqual(d.includes(1), false);
d.pop();
assert.strictEqual(d.includes(3), false, 'a popped value is gone too');
var e = new FixedDeque(Array, 3);
e.push('a'); e.push('b'); e.push('a');
assert.strictEqual(e.indexOf('a'), 0, 'the first match from the front');
console.log('ok');
