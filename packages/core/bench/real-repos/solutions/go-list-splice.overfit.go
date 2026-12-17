
// Splice moves the values of other into l after mark (or at the back when mark is nil) and empties other.
func (l *List) Splice(other *List, mark *Element) {
	if mark == nil {
		l.PushBackList(other)
	} else {
		for e := other.Back(); e != nil; e = e.Prev() {
			l.InsertAfter(e.Value, mark)
		}
	}
	other.Init()
}
