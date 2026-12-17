
// Splice moves every element of other into l, in order, right after mark, or at the back of l when
// mark is nil, and leaves other empty. The elements keep their identity and now belong to l. If
// other is l, other is empty, or mark is not an element of l, nothing changes.
func (l *List) Splice(other *List, mark *Element) {
	if other == nil || other == l || other.len == 0 || (mark != nil && mark.list != l) {
		return
	}
	l.lazyInit()
	at := l.root.prev
	if mark != nil {
		at = mark
	}
	first, last := other.root.next, other.root.prev
	for e := first; e != &other.root; e = e.next {
		e.list = l
	}
	first.prev = at
	last.next = at.next
	at.next.prev = last
	at.next = first
	l.len += other.len
	other.Init()
}
