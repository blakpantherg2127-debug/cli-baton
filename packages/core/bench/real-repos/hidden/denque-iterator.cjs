// Hidden check (never shown to agents): a Denque can be iterated again, and in nested loops.
var assert = require('assert');
var path = require('path');
var Denque = require(path.resolve('index.js'));
var q = new Denque([1, 2, 3]);
assert.deepStrictEqual([...q], [1, 2, 3]);
assert.deepStrictEqual([...q], [1, 2, 3], 'a second iteration starts again from the front');
var pairs = [];
for (var a of q) for (var b of q) pairs.push('' + a + b);
assert.strictEqual(pairs.length, 9, 'nested loops each get their own iterator');
var w = new Denque();
for (var i = 0; i < 40; i++) w.push(i);
for (var j = 0; j < 30; j++) w.shift();
for (var k = 0; k < 25; k++) w.push(100 + k);
assert.deepStrictEqual(Array.from(w), w.toArray());
console.log('ok');
