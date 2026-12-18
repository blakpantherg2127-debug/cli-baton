    def index(self, key):
        for i, k in enumerate(self):
            if k == key:
                return i
        return -1

