# Visible check for starlette-host-authority: URL ignores a Host header with an out-of-range port.
import sys
sys.path.insert(0, ".")
from starlette.datastructures import URL

def test_out_of_range_port_falls_back_to_server():
    u = URL(scope={"scheme": "http", "server": ("testserver", 80), "path": "/p", "query_string": b"",
                   "headers": [(b"host", b"testserver:65536")]})
    assert u.netloc == "testserver", u.netloc
