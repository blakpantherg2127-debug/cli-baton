/**
 * Builds a deque from any iterable (an array, a Set, a generator), in its order.
 * @param iterable
 * @param options passed on to the constructor
 */
Denque.from = function from(iterable, options) {
  var deque = new Denque([], options);
  var it = iterable[Symbol.iterator]();
  for (var step = it.next(); !step.done; step = it.next()) deque.push(step.value);
  return deque;
};

