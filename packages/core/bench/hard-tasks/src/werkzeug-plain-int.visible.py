# Visible check for werkzeug-plain-int: the Age header no longer accepts a leading "+".
import sys
sys.path.insert(0, "src")
from datetime import timedelta
from werkzeug.http import parse_age

def test_age():
    assert parse_age("10") == timedelta(seconds=10)
    assert parse_age("+10") is None
