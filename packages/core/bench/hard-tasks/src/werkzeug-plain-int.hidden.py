# Hidden check for werkzeug-plain-int: strict integers in every place the request names.
import sys
sys.path.insert(0, "src")
import io, time
from datetime import timedelta
from werkzeug.http import parse_age
from werkzeug.wrappers import Response
from werkzeug.test import create_environ

BAD_DECIMAL = ["+10", "1_0", "\u0661\u0660", "\U0001d7d9\U0001d7d8", "1 0", ""]

def test_parse_age_strict():
    assert parse_age("10") == timedelta(seconds=10)
    assert parse_age(" 10 ") == timedelta(seconds=10)
    assert parse_age("0") == timedelta(0)
    for v in BAD_DECIMAL + ["-1", "ten", "1.5"]:
        assert parse_age(v) is None, v

def test_response_age_strict():
    r = Response()
    r.headers["Age"] = "+10"
    assert r.age is None
    r.headers["Age"] = "1_0"
    assert r.age is None
    r.headers["Age"] = "12"
    assert r.age == timedelta(seconds=12)

def _read_chunked(body):
    from werkzeug.serving import DechunkedInput
    return DechunkedInput(io.BytesIO(body)).read()

def test_chunk_sizes_are_hex_and_strict():
    assert _read_chunked(b"a\r\n0123456789\r\n0\r\n\r\n") == b"0123456789"
    assert _read_chunked(b"A\r\n0123456789\r\n0\r\n\r\n") == b"0123456789"
    assert _read_chunked(b" 5 \r\nhello\r\n0\r\n\r\n") == b"hello"
    for size in (b"+a", b"1_0", b"a b", b"g"):
        try:
            _read_chunked(size + b"\r\n0123456789abcdef\r\n0\r\n\r\n")
        except OSError as e:
            assert "Invalid chunk header" in str(e), (size, str(e))
        else:
            raise AssertionError("chunk size %r was accepted" % size)

def _debugger():
    from werkzeug.debug import DebuggedApplication
    d = DebuggedApplication(lambda e, s: [], evalex=True, pin_security=True)
    d.pin = "123-456-789"
    return d

def _trust(d, ts):
    from werkzeug.debug import hash_pin
    env = create_environ(headers={"Cookie": "%s=%s|%s" % (d.pin_cookie_name, ts, hash_pin(d.pin))})
    return d.check_pin_trust(env)

def test_debugger_pin_cookie_timestamp_strict():
    d = _debugger()
    now = int(time.time())
    assert _trust(d, str(now)) is True
    for ts in ("+%d" % now, "%d_0" % (now // 10), "%d.0" % now):
        assert _trust(d, ts) is False, ts
