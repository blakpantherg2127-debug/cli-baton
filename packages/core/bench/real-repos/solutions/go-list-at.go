
// At returns the element at position i counting from the front (0 is the front). A negative i
// counts from the back (-1 is the back). It returns nil when i is out of range.
func (l *List) At(i int) *Element {
	if i < 0 {
		i += l.len
	}
	if i < 0 || i >= l.len {
		return nil
	}
	if i < l.len/2 {
		e := l.Front()
		for ; i > 0; i-- {
			e = e.Next()
		}
		return e
	}
	e := l.Back()
	for j := l.len - 1; j > i; j-- {
		e = e.Prev()
	}
	return e
}
