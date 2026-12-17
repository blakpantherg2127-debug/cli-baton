/**
 * Iterates over the deque from front to back.
 */
if (typeof Symbol !== 'undefined' && Symbol.iterator) {
  Denque.prototype[Symbol.iterator] = function () {
    var self = this;
    if (!this._iter) {
      var i = 0;
      this._iter = {
        next: function () {
          if (i >= self.size()) return { value: undefined, done: true };
          return { value: self.peekAt(i++), done: false };
        }
      };
    }
    return this._iter;
  };
}

