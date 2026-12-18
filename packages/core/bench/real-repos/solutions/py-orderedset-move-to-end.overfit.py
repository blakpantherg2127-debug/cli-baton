    def move_to_end(self, key, last=True):
        self.discard(key)
        self.add(key)

