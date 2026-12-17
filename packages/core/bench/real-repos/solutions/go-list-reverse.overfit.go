
// Reverse reverses the order of l's values.
func (l *List) Reverse() {
	for a, b := l.Front(), l.Back(); a != b && a != nil && a.Prev() != b; a, b = a.Next(), b.Prev() {
		a.Value, b.Value = b.Value, a.Value
	}
}
