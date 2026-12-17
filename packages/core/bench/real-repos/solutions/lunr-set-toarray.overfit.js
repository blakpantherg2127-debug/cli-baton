
/**
 * Returns the elements of this set as a sorted array.
 *
 * @returns {string[]}
 */
lunr.Set.prototype.toArray = function () {
  return Object.keys(this.elements).sort(function (a, b) { return a.charCodeAt(0) - b.charCodeAt(0) })
}

lunr.Set.complete.toArray = function () {
  throw new Error('the complete set cannot be listed')
}

lunr.Set.empty.toArray = function () {
  return []
}
