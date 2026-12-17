// Hidden check: sets of the same size with different elements are not equal.
var assert = require('assert');
var path = require('path');
require('child_process').execSync('make -s lunr.js', { stdio: 'ignore' });
var lunr = require(path.resolve('lunr.js'));
assert.strictEqual(new lunr.Set(['foo', 'bar']).equals(new lunr.Set(['foo', 'qux'])), false);
assert.strictEqual(new lunr.Set(['a', 'b', 'c']).equals(new lunr.Set(['c', 'b', 'a'])), true);
assert.strictEqual(new lunr.Vector([0, 1]).equals(new lunr.Vector([1, 1])), false, 'same value, another dimension');
console.log('ok');
