
/**
 * Returns a new vector with every value multiplied by factor.
 *
 * @param {Number} factor - The factor to scale by.
 * @returns {lunr.Vector}
 */
lunr.Vector.prototype.scale = function (factor) {
  var elements = this.elements.slice()
  for (var i = 1; i < elements.length; i += 2) {
    elements[i] = elements[i] * factor
  }
  return new lunr.Vector(elements)
}
