    def index(self, key):
        for i, k in enumerate(self):
            if k == key:
                return i
        raise ValueError(f"{key!r} is not in the set")

