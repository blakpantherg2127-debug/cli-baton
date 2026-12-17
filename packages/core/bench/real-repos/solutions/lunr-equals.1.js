
/**
 * Returns whether this set has the same elements as another set.
 *
 * @param {lunr.Set} other - set to compare with.
 * @returns {boolean}
 */
lunr.Set.prototype.equals = function (other) {
  var mine = Object.keys(this.elements)
  if (other === lunr.Set.complete) return false
  if (other === lunr.Set.empty) return mine.length === 0
  if (mine.length !== Object.keys(other.elements).length) return false
  return mine.every(function (e) { return other.contains(e) })
}

lunr.Set.complete.equals = function (other) {
  return other === this
}

lunr.Set.empty.equals = function (other) {
  return other !== lunr.Set.complete && (other === this || Object.keys(other.elements).length === 0)
}
