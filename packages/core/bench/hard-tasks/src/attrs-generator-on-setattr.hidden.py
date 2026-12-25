# Hidden check for attrs-generator-on-setattr: before/after semantics, errors and every way to attach a hook.
import sys
sys.path.insert(0, "src")
import attr, attrs

def raises(exc, fn, match=None):
    try:
        fn()
    except exc as e:
        if match and match not in str(e):
            raise AssertionError("message %r lacks %r" % (str(e), match))
        return
    raise AssertionError("%s not raised" % exc.__name__)

def test_code_after_yield_runs_after_the_assignment():
    calls = []
    def hook(instance, attribute, value):
        calls.append(("pre", attribute.name, instance.x))
        yield value * 2
        calls.append(("post", attribute.name, instance.x))

    for deco in (attr.s, attr.s(slots=True)):
        calls.clear()
        @deco
        class C:
            x = attr.ib(on_setattr=hook)
        c = C(1)
        assert calls == [], "hooks must not run in __init__"
        c.x = 5
        assert calls == [("pre", "x", 1), ("post", "x", 10)], calls
        assert c.x == 10

def test_plain_hooks_still_work_and_unhooked_fields_untouched():
    def plain(instance, attribute, value):
        return value + 1
    @attrs.define
    class C:
        a: int = attrs.field(on_setattr=plain)
        b: int = attrs.field(on_setattr=attrs.setters.NO_OP)
        c: int = 0
    o = C(1, 1)
    o.a = 1; o.b = 7; o.c = 9
    assert (o.a, o.b, o.c) == (2, 7, 9)

def test_class_level_generator_hook():
    seen = []
    def hook(instance, attribute, value):
        seen.append(attribute.name)
        yield value
        seen.append("after-" + attribute.name)
    @attr.s(on_setattr=hook)
    class C:
        x = attr.ib()
        y = attr.ib()
    c = C(1, 2)
    assert seen == []
    c.x = 10; c.y = 20
    assert (c.x, c.y) == (10, 20)
    assert seen == ["x", "after-x", "y", "after-y"]

    @attrs.define(on_setattr=hook)
    class D:
        z: int
    seen.clear()
    d = D(1); d.z = 3
    assert d.z == 3 and seen == ["z", "after-z"]

def test_error_before_yield_leaves_value_unchanged():
    def hook(instance, attribute, value):
        if value < 0:
            raise ValueError("negative")
        yield value
    @attrs.define
    class C:
        x: int = attrs.field(on_setattr=hook)
    c = C(1)
    raises(ValueError, lambda: setattr(c, "x", -5), "negative")
    assert c.x == 1
    c.x = 4
    assert c.x == 4

def test_error_after_yield_propagates_with_value_set():
    def hook(instance, attribute, value):
        yield value
        raise RuntimeError("post failure")
    @attr.s
    class C:
        x = attr.ib(on_setattr=hook)
    c = C("old")
    raises(RuntimeError, lambda: setattr(c, "x", "new"), "post failure")
    assert c.x == "new"

def test_yielding_twice_is_an_error_and_closes_the_generator():
    state = {"closed": False}
    def hook(instance, attribute, value):
        try:
            yield "first"
            yield "second"
        finally:
            state["closed"] = True
    @attr.s
    class C:
        x = attr.ib(on_setattr=hook)
    c = C("old")
    raises(RuntimeError, lambda: setattr(c, "x", "new"), "yielded more than once")
    assert c.x == "first"
    assert state["closed"] is True

def test_generator_hook_on_inherited_field():
    log = []
    def hook(instance, attribute, value):
        yield value
        log.append(value)
    @attrs.define
    class Base:
        x: int = attrs.field(on_setattr=hook)
    @attrs.define
    class Child(Base):
        y: int = 0
    c = Child(1)
    c.x = 2
    assert c.x == 2 and log == [2]

def test_unhashable_callable_hook():
    class Hook:
        __hash__ = None
        def __init__(self):
            self.n = 0
        def __call__(self, instance, attribute, value):
            self.n += 1
            return value
    h = Hook()
    @attrs.define
    class C:
        x: int = attrs.field(on_setattr=h)
    c = C(1)
    c.x = 3
    assert c.x == 3 and h.n == 1
