/**
 * Method used to get the item at the given index, negative indexes counting from the end.
 *
 * @param  {number} index - Index.
 * @return {any}
 */
FixedDeque.prototype.at = function(index) {
  if (index < 0)
    index += this.capacity;

  if (index < 0 || index >= this.size)
    return;

  return this.get(index);
};

