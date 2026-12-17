/**
 * Method used to rotate the deque: n items move from the end to the start
 * (or from the start to the end when n is negative).
 *
 * @param  {number} n - Steps.
 * @return {FixedDeque}
 */
FixedDeque.prototype.rotate = function(n) {
  if (!this.size)
    return this;

  if (n < 0)
    n += this.capacity;
  n %= this.size;

  for (var i = 0; i < n; i++)
    this.unshift(this.pop());

  return this;
};

