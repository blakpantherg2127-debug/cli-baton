// Hidden check: toArray() sorts whole strings, not only their first letter.
var assert = require('assert');
var path = require('path');
require('child_process').execSync('make -s lunr.js', { stdio: 'ignore' });
var lunr = require(path.resolve('lunr.js'));
assert.deepStrictEqual(new lunr.Set(['bz', 'ba', 'a', 'bb']).toArray(), ['a', 'ba', 'bb', 'bz']);
assert.deepStrictEqual(new lunr.Set(['foo']).union(new lunr.Set(['fob', 'fa'])).toArray(), ['fa', 'fob', 'foo']);
console.log('ok');
