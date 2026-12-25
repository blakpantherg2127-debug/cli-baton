# Hidden check for attrs-kw-only-marker: every requirement in the request, through the public API.
import sys
sys.path.insert(0, "src")
import dataclasses, inspect, typing
import attr, attrs

def raises(exc, fn, match=None):
    try:
        fn()
    except exc as e:
        if match and match not in str(e):
            raise AssertionError("message %r lacks %r" % (str(e), match))
        return
    raise AssertionError("%s not raised" % exc.__name__)

_count = [0]
def make(src, extra=None):
    # Runs class definitions in a module of their own, as a user's module would be.
    import types
    _count[0] += 1
    mod = types.ModuleType("hidden_kw_only_%d" % _count[0])
    sys.modules[mod.__name__] = mod
    ns = mod.__dict__
    ns.update({"attrs": attrs, "attr": attr, "dataclasses": dataclasses, "typing": typing})
    ns.update(extra or {})
    exec(src, ns)
    return ns

def test_exported_from_both_packages():
    assert attrs.KW_ONLY is attr.KW_ONLY
    assert "KW_ONLY" in attrs.__all__ and "KW_ONLY" in attr.__all__

def test_fields_after_marker_are_keyword_only_and_marker_is_not_a_field():
    @attrs.define
    class C:
        x: int = 1
        _: attrs.KW_ONLY
        y: int
        z: int = attrs.field(default=3)
    assert attrs.asdict(C(y=2)) == {"x": 1, "y": 2, "z": 3}
    assert list(attrs.fields_dict(C)) == ["x", "y", "z"]
    assert [a.kw_only for a in attrs.fields(C)] == [False, True, True]
    assert C.__match_args__ == ("x",)
    raises(TypeError, lambda: C(1, 2))
    assert not hasattr(C(y=1), "_")

def test_works_with_slots_frozen_and_old_api():
    for deco in (attrs.define(slots=False), attrs.frozen, attr.s(auto_attribs=True)):
        @deco
        class C:
            a: int
            _: attr.KW_ONLY
            b: int
        assert attrs.astuple(C(1, b=2)) == (1, 2)
        raises(TypeError, lambda: C(1, 2))

def test_string_annotations_and_future_import():
    for marker in ("KW_ONLY", "attrs.KW_ONLY", "attr.KW_ONLY", "'attr.KW_ONLY'"):
        ns = make("@attrs.define\nclass C:\n    x: int\n    _: %r\n    y: int\n" % marker)
        C = ns["C"]
        assert attrs.astuple(C(1, y=2)) == (1, 2), marker
        raises(TypeError, lambda: C(1, 2))
    ns = make("from __future__ import annotations\nfrom attrs import KW_ONLY\n@attrs.define\nclass C:\n    x: int\n    _: KW_ONLY\n    y: int\n")
    raises(TypeError, lambda: ns["C"](1, 2))
    assert ns["C"](1, y=2).y == 2
    ns = make("@attrs.define\nclass C:\n    x: int\n    _: typing.ForwardRef('attrs.KW_ONLY')\n    y: int\n")
    raises(TypeError, lambda: ns["C"](1, 2))

def test_similar_names_are_ordinary_annotations():
    ns = make("@attrs.define\nclass C:\n    x: 'attrs.KW_ONLY_SUFFIX'\n    y: 'MY_KW_ONLY'\n    z: int\n")
    assert attrs.astuple(ns["C"](1, 2, 3)) == (1, 2, 3)

def test_dataclasses_marker_is_accepted():
    for marker in (dataclasses.KW_ONLY, "dataclasses.KW_ONLY"):
        @attrs.define
        class C:
            x: int
            _: marker
            y: int
        assert attrs.astuple(C(1, y=2)) == (1, 2)
        raises(TypeError, lambda: C(1, 2))

def test_two_markers_raise():
    def build():
        @attrs.define
        class C:
            first: attrs.KW_ONLY
            x: int
            second: attrs.KW_ONLY
    raises(TypeError, build)

def test_field_assigned_to_marker_raises():
    def build():
        @attrs.define
        class C:
            _: attrs.KW_ONLY = attrs.field(default=3)
            x: int
    raises(TypeError, build)

def test_explicit_kw_only_false_and_inheritance():
    @attr.s(auto_attribs=True)
    class Base:
        x: int = 15
        sep: attr.KW_ONLY
        y: int = 0

    @attrs.define
    class Child(Base):
        z: int = 10
        _: attrs.KW_ONLY
        t: int = attrs.field(kw_only=False, default=0)
        w: int

    c = Child(1, 2, 3, y=4, w=5)
    assert attrs.astuple(c) == (1, 4, 2, 3, 5)
    assert Child.__match_args__ == ("x", "z", "t")
    assert list(inspect.signature(Child).parameters) == ["x", "z", "t", "y", "w"]

    @attrs.define
    class Plain:
        a: int
    @attrs.define
    class Sub(Plain):
        _: attrs.KW_ONLY
        b: int
    s = Sub(1, b=2)
    assert attrs.fields(Sub).a.kw_only is False and attrs.fields(Sub).b.kw_only is True

def test_resolve_types_with_quoted_marker():
    for slots in (True, False):
        annotations = {"_": "attrs.KW_ONLY", "x": "int"}
        ns = make("@attrs.resolve_types\n@attrs.define(slots=%r)\nclass C:\n    __annotations__ = annotations\n" % slots, {"annotations": annotations})
        C = ns["C"]
        assert annotations["_"] == "attrs.KW_ONLY", "the class's annotations were changed"
        assert attrs.fields(C).x.type is int
        assert C(x=1).x == 1

def test_field_transformer_sees_keyword_only():
    seen = []
    def transform(cls, fields):
        seen.extend(f.kw_only for f in fields)
        return [f.evolve(kw_only=False) for f in fields]
    @attrs.frozen(field_transformer=transform)
    class C:
        _: attrs.KW_ONLY
        x: int
    assert seen == [True]
    assert C(1).x == 1
