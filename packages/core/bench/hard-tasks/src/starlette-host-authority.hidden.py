# Hidden check for starlette-host-authority: one Host parser for URL, both middlewares and Host routes.
import sys
sys.path.insert(0, ".")
import asyncio
from starlette.datastructures import URL
from starlette.middleware.httpsredirect import HTTPSRedirectMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.responses import PlainTextResponse
from starlette.routing import Host, Router

def scope_for(host=None, server=("testserver", 80), scheme="http", path="/p"):
    headers = [] if host is None else [(b"host", host.encode("latin-1"))]
    s = {"type": "http", "scheme": scheme, "method": "GET", "path": path, "raw_path": path.encode(), "root_path": "",
         "query_string": b"", "headers": headers, "http_version": "1.1", "client": ("1.2.3.4", 1234)}
    if server is not None:
        s["server"] = server
    return s

def call(app, scope):
    out = {}
    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}
    async def send(m):
        if m["type"] == "http.response.start":
            out["status"] = m["status"]
            out["headers"] = {k.decode().lower(): v.decode() for k, v in m["headers"]}
        elif m["type"] == "http.response.body":
            out["body"] = out.get("body", b"") + m.get("body", b"")
    asyncio.run(app(scope, receive, send))
    return out

def url(host, server=("testserver", 80)):
    return URL(scope=scope_for(host, server))

def test_url_uses_valid_host_headers():
    assert url("example.com:8080").netloc == "example.com:8080"
    u = url("example.com:000080")
    assert str(u) == "http://example.com:000080/p" and u.port == 80
    assert url("[::1]:8000").netloc == "[::1]:8000"
    u = url("[v1.foo]")
    assert u.netloc == "[v1.foo]" and u.hostname == "v1.foo"

def test_url_falls_back_to_server_for_bad_host_headers():
    for bad in ["foo:65536", "foo:100000", "[:::]", "[::ffff:999.999.999.999]", "[V1.foo]", "a/b", "x:y"]:
        assert url(bad).netloc == "testserver", bad
    assert url("foo:65535").netloc == "foo:65535"

def test_url_brackets_an_ipv6_server_address():
    for server, netloc in [(("::1", 80), "[::1]"), (("::1", 8000), "[::1]:8000")]:
        u = url("[:::]", server)
        assert u.netloc == netloc, u.netloc
        assert u.hostname == "::1"

def test_https_redirect_uses_the_parsed_host():
    app = HTTPSRedirectMiddleware(PlainTextResponse("OK"))
    for host, location in [("testserver:000080", "https://testserver/p"), ("testserver:65536", "https://testserver/p"), ("[:::]", "https://testserver/p")]:
        r = call(app, scope_for(host))
        assert r["status"] == 307 and r["headers"]["location"] == location, (host, r)
    r = call(app, scope_for("[:::]", server=("::1", 80)))
    assert r["headers"]["location"] == "https://[::1]/p", r

def test_https_redirect_without_any_usable_host_is_400():
    app = HTTPSRedirectMiddleware(PlainTextResponse("OK"))
    for host in ["testserver:65536", "[:::]"]:
        r = call(app, scope_for(host, server=None))
        assert r["status"] == 400 and r["body"] == b"Invalid host header", (host, r)

def test_trusted_host_middleware():
    app = TrustedHostMiddleware(PlainTextResponse("OK"), allowed_hosts=["[::1]", "[v1.foo]", "api_service", "*.example.com"])
    cases = {"[::1]": 200, "[::1]:8000": 200, "[v1.foo]": 200, "[:::]": 400, "[::ffff:999.999.999.999]": 400,
             "api_service:000080": 200, "api_service:65536": 200, "api_service:100000": 200, "sub.example.com:443": 200,
             "evil.com": 400}
    for host, status in cases.items():
        assert call(app, scope_for(host))["status"] == status, host
    assert call(app, scope_for(None))["status"] == 400

def test_host_routes_match_by_host_ignoring_port_and_reject_bad_hosts():
    app = Router(routes=[Host("api.example.org", app=PlainTextResponse("api")),
                         Host("[::1]", app=PlainTextResponse("loopback")),
                         Host("[2001:db8::1]", app=PlainTextResponse("doc")),
                         Host("[v1.foo]", app=PlainTextResponse("future")),
                         Host("port.example.org:8000", app=PlainTextResponse("ported"))])
    for host, body in [("api.example.org", b"api"), ("api.example.org:000080", b"api"), ("api.example.org:65536", b"api"),
                       ("[::1]", b"loopback"), ("[::1]:8443", b"loopback"), ("[2001:db8::1]", b"doc"), ("[v1.foo]", b"future"),
                       ("port.example.org", b"ported")]:
        r = call(app, scope_for(host))
        assert r["status"] == 200 and r["body"] == body, (host, r)
    for host in ["api.example.org:evil", "[:::]"]:
        assert call(app, scope_for(host))["status"] == 404, host
