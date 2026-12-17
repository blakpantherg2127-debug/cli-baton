// Acceptance check: lunr.Set#toArray() lists a finite set's elements, sorted; empty gives [].
var assert = require('assert');
var path = require('path');
require('child_process').execSync('make -s lunr.js', { cwd: path.join(__dirname, '..'), stdio: 'ignore' });
var lunr = require('../lunr.js');
var s = new lunr.Set(['foo', 'bar', 'baz']);
assert.strictEqual(typeof s.toArray, 'function');
assert.deepStrictEqual(s.toArray(), ['bar', 'baz', 'foo']);
assert.deepStrictEqual(lunr.Set.empty.toArray(), []);
assert.deepStrictEqual(s.intersect(new lunr.Set(['foo', 'qux'])).toArray(), ['foo']);
assert.throws(function () { lunr.Set.complete.toArray(); }, /complete/i, 'the complete set has no finite list');
console.log('ok');
