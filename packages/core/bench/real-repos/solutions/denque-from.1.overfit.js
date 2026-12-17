/**
 * Builds a deque from an array, a Set or a generator, in its order.
 * @param iterable
 * @param options passed on to the constructor
 */
Denque.from = function from(iterable, options) {
  var items;
  if (Array.isArray(iterable)) items = iterable.slice();
  else if (iterable instanceof Set) items = Array.from(iterable);
  else if (iterable && typeof iterable.next === 'function') {
    items = [];
    for (var s = iterable.next(); !s.done; s = iterable.next()) items.push(s.value);
  } else items = [];
  var deque = new Denque([], options);
  for (var i = 0; i < items.length; i++) deque.push(items[i]);
  return deque;
};

