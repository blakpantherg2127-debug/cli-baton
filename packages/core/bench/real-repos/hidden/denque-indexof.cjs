// Hidden check: indexOf and includes use strict equality and agree with each other.
var assert = require('assert');
var path = require('path');
var Denque = require(path.resolve('index.js'));
var d = new Denque([0, '0', null, undefined, false]);
assert.strictEqual(d.indexOf('0'), 1, "'0' is not 0");
assert.strictEqual(d.indexOf(undefined), 3, 'undefined is not null');
assert.strictEqual(d.indexOf(false), 4);
assert.strictEqual(d.indexOf(''), -1);
assert.strictEqual(new Denque([1]).indexOf('1'), -1);
[0, '0', null, undefined, false, '', 1].forEach(function (v) { assert.strictEqual(d.includes(v), d.indexOf(v) !== -1); });
console.log('ok');
