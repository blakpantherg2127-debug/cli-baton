/**
 * Method used to find the position of an item strictly equal to value,
 * counted from the first item, or -1.
 *
 * @param  {any}    value - Value to look for.
 * @return {number}
 */
FixedDeque.prototype.indexOf = function(value) {
  if (!this.size)
    return -1;

  for (var j = 0; j < this.capacity; j++) {
    if (this.items[j] === value)
      return (j - this.start + this.capacity) % this.capacity;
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

