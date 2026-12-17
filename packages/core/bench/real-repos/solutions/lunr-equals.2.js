
/**
 * Returns whether this vector has the same values in the same dimensions as another vector.
 *
 * @param {lunr.Vector} other - vector to compare with.
 * @returns {boolean}
 */
lunr.Vector.prototype.equals = function (other) {
  var a = this.elements, b = other.elements
  if (a.length !== b.length) return false
  for (var i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}
