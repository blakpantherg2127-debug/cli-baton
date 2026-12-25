# Visible check for attrs-generator-on-setattr: a generator hook's yielded value is what gets set.
import sys
sys.path.insert(0, "src")
import attrs

def test_yielded_value_is_set():
    def hook(instance, attribute, value):
        yield value.upper()

    @attrs.define
    class C:
        x: str = attrs.field(on_setattr=hook)

    c = C("hello")
    assert c.x == "hello"
    c.x = "world"
    assert c.x == "WORLD"
