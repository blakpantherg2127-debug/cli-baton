
// At returns the element at position i; a negative i counts from the back.
func (l *List) At(i int) *Element {
	if i < 0 {
		i += l.Len()
	}
	e := l.Front()
	for ; i > 0 && e != nil; i-- {
		e = e.Next()
	}
	return e
}
