// Acceptance check: FixedDeque#indexOf and #includes, correct after wrapping; both declared in the typings.
var assert = require('assert');
var fs = require('fs');
var path = require('path');
var FixedDeque = require('../fixed-deque.js');
var d = new FixedDeque(Array, 4);
d.push(1); d.push(2); d.push(3); d.shift(); d.push(4); d.push(5);
// d is [2, 3, 4, 5], wrapped around
assert.strictEqual(typeof d.indexOf, 'function');
assert.strictEqual(d.indexOf(2), 0);
assert.strictEqual(d.indexOf(5), 3);
assert.strictEqual(d.indexOf(1), -1, 'a shifted-out value is gone');
assert.strictEqual(d.includes(4), true);
assert.strictEqual(d.includes('4'), false, 'strict equality');
assert.strictEqual(new FixedDeque(Array, 2).indexOf(undefined), -1);
var dts = fs.readFileSync(path.join(__dirname, '..', 'fixed-deque.d.ts'), 'utf8');
assert.match(dts, /\bindexOf\s*\(\s*value\s*:/, 'fixed-deque.d.ts declares indexOf');
assert.match(dts, /\bincludes\s*\(\s*value\s*:/, 'fixed-deque.d.ts declares includes');
console.log('ok');
