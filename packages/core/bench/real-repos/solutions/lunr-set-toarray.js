
/**
 * Returns the elements of this set as a sorted array. The complete set
 * cannot be listed, so asking for its elements throws.
 *
 * @returns {string[]}
 */
lunr.Set.prototype.toArray = function () {
  return Object.keys(this.elements).sort()
}

lunr.Set.complete.toArray = function () {
  throw new Error('the complete set cannot be listed')
}

lunr.Set.empty.toArray = function () {
  return []
}
