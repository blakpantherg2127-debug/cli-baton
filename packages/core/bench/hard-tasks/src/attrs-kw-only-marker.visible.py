# Visible check for attrs-kw-only-marker: attrs.KW_ONLY makes the fields after it keyword-only.
import sys
sys.path.insert(0, "src")
import attrs

def test_marker():
    @attrs.define
    class C:
        x: int
        _: attrs.KW_ONLY
        y: int
    c = C(1, y=2)
    assert (c.x, c.y) == (1, 2)
    try:
        C(1, 2)
    except TypeError:
        pass
    else:
        raise AssertionError("y should be keyword-only")
    assert [a.name for a in attrs.fields(C)] == ["x", "y"]
