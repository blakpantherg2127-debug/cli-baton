
// Reverse reverses the order of l's elements in place. The elements themselves stay in l, so
// pointers to them remain valid; only their order changes.
func (l *List) Reverse() {
	if l.len < 2 {
		return
	}
	e := &l.root
	for {
		e.next, e.prev = e.prev, e.next
		e = e.prev // the old next
		if e == &l.root {
			return
		}
	}
}
