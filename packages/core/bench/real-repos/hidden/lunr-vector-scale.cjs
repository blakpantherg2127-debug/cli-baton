// Hidden check: scale() covers every dimension of a longer vector.
var assert = require('assert');
var path = require('path');
require('child_process').execSync('make -s lunr.js', { stdio: 'ignore' });
var lunr = require(path.resolve('lunr.js'));
var v = new lunr.Vector([0, 1, 3, 2, 7, 4, 9, 6]);
assert.deepStrictEqual(v.scale(3).toArray(), [3, 6, 12, 18]);
assert.deepStrictEqual(v.toArray(), [1, 2, 4, 6]);
assert.deepStrictEqual(new lunr.Vector([]).scale(2).toArray(), []);
console.log('ok');
