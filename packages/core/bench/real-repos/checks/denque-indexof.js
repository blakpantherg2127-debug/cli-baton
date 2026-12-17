// Acceptance check: indexOf(value) gives the position from the front (or -1), and includes(value) whether it is there.
var assert = require('assert');
var Denque = require('../index.js');
var w = new Denque();
for (var i = 0; i < 8; i++) w.push(i);
for (var j = 0; j < 5; j++) w.shift();
w.push(8); w.push(9); w.unshift('a');
// w is now ['a', 5, 6, 7, 8, 9], wrapped around its buffer
assert.strictEqual(typeof w.indexOf, 'function');
assert.strictEqual(w.indexOf('a'), 0);
assert.strictEqual(w.indexOf(9), 5);
assert.strictEqual(w.indexOf(1), -1, 'a shifted-out value is gone');
assert.strictEqual(w.includes(7), true);
assert.strictEqual(w.includes('7'), false, 'strict equality');
assert.strictEqual(new Denque().indexOf(undefined), -1);
var d = new Denque([1, 2, 1]);
assert.strictEqual(d.indexOf(1), 0, 'the first match');
console.log('ok');
