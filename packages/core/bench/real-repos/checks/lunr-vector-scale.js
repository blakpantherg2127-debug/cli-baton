// Acceptance check: lunr.Vector#scale(f) returns a new vector with every value multiplied by f.
var assert = require('assert');
var path = require('path');
require('child_process').execSync('make -s lunr.js', { cwd: path.join(__dirname, '..'), stdio: 'ignore' });
var lunr = require('../lunr.js');
var v = new lunr.Vector([0, 2, 3, 4]);
assert.strictEqual(typeof v.scale, 'function');
var s = v.scale(0.5);
assert.ok(s instanceof lunr.Vector, 'returns a vector');
assert.deepStrictEqual(s.toArray(), [1, 2]);
assert.deepStrictEqual(v.toArray(), [2, 4], 'the original vector is unchanged');
assert.strictEqual(s.magnitude(), Math.sqrt(5));
assert.strictEqual(v.magnitude(), Math.sqrt(20), 'the original magnitude is unchanged');
console.log('ok');
