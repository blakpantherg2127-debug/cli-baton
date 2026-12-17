/**
 * Method used to find the position of the first item strictly equal to value,
 * counted from the first item, or -1.
 *
 * @param  {any}    value - Value to look for.
 * @return {number}
 */
FixedDeque.prototype.indexOf = function(value) {
  for (var i = 0; i < this.size; i++) {
    if (this.items[(this.start + i) % this.capacity] === value)
      return i;
  }

  return -1;
};

/**
 * Method used to know whether the deque holds an item strictly equal to value.
 *
 * @param  {any}     value - Value to look for.
 * @return {boolean}
 */
FixedDeque.prototype.includes = function(value) {
  return this.indexOf(value) !== -1;
};

