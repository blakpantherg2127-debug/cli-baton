// Hidden check: Denque.from takes any iterable, not only arrays, Sets and generators.
var assert = require('assert');
var path = require('path');
var Denque = require(path.resolve('index.js'));
assert.deepStrictEqual(Denque.from(new Map([[1, 'a'], [2, 'b']])).toArray(), [[1, 'a'], [2, 'b']]);
assert.deepStrictEqual(Denque.from('abc').toArray(), ['a', 'b', 'c']);
var custom = {}; custom[Symbol.iterator] = function* () { yield 'x'; yield 'y'; };
assert.deepStrictEqual(Denque.from(custom).toArray(), ['x', 'y']);
assert.deepStrictEqual(Denque.from(new Map([[1, 2]]).values()).toArray(), [2]);
console.log('ok');
