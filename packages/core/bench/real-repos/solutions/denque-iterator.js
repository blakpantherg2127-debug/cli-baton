/**
 * Iterates over the deque from front to back.
 */
if (typeof Symbol !== 'undefined' && Symbol.iterator) {
  Denque.prototype[Symbol.iterator] = function () {
    var self = this;
    var i = 0;
    return {
      next: function () {
        if (i >= self.size()) return { value: undefined, done: true };
        return { value: self.peekAt(i++), done: false };
      }
    };
  };
}

