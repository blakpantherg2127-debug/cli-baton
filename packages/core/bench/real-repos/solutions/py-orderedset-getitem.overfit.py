    def __getitem__(self, i):
        for j, k in enumerate(self):
            if j == i:
                return k

