/**
 * Returns the position of the first item equal to value, from the front, or -1.
 */
Denque.prototype.indexOf = function indexOf(value) {
  var len = this.size();
  for (var i = 0; i < len; i++) {
    if (this._list[(this._head + i) & this._capacityMask] == value) return i;
  }
  return -1;
};

/**
 * Whether an item strictly equal to value is in the deque.
 */
Denque.prototype.includes = function includes(value) {
  var len = this.size();
  for (var i = 0; i < len; i++) {
    if (this._list[(this._head + i) & this._capacityMask] === value) return true;
  }
  return false;
};

