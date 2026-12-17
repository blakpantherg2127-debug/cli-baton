    def move_to_end(self, key, last=True):
        if key not in self.map:
            raise KeyError(key)
        self.discard(key)
        if last:
            self.add(key)
        else:
            first = self.end[2]
            first[1] = self.end[2] = self.map[key] = [key, self.end, first]

