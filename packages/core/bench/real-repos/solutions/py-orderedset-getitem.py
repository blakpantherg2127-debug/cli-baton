    def __getitem__(self, i):
        n = len(self)
        if i < 0:
            i += n
        if not 0 <= i < n:
            raise IndexError("OrderedSet index out of range")
        for j, k in enumerate(self):
            if j == i:
                return k

