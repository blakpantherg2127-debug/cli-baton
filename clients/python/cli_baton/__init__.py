"""Python client for `npx cli-baton serve` (stdlib only).

    from cli_baton import Gateway
    gw = Gateway()                       # token from CLI_BATON_TOKEN or `npx cli-baton token`
    r = gw.run("best", "Plan the migration", session_id="migrate-db")
    print(r.text, r.target)

The server speaks the OpenAI chat-completions API, so the official `openai` package works too:
    OpenAI(base_url="http://127.0.0.1:4100/v1", api_key=<token>)
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Iterator

__all__ = ["Gateway", "GatewayError", "RunResult"]


class GatewayError(Exception):
    def __init__(self, status: int, body: dict[str, Any]):
        err = body.get("error", {}) if isinstance(body, dict) else {}
        super().__init__(err.get("message") or f"HTTP {status}")
        self.status = status
        self.code = err.get("code")
        self.cls = err.get("class")
        self.hint = err.get("hint")
        self.retry_at = err.get("retry_at")
        self.attempts = err.get("attempts")

    def __str__(self) -> str:
        base = super().__str__()
        return f"[{self.code}] {base}" + (f"\nhint: {self.hint}" if self.hint else "")


@dataclass
class RunResult:
    text: str
    target: str
    model: str | None
    data: Any = None
    session_id: str | None = None
    handoff: dict | None = None
    attempts: list = field(default_factory=list)
    usage: dict = field(default_factory=dict)
    raw: dict = field(default_factory=dict)


def _default_token() -> str:
    tok = os.environ.get("CLI_BATON_TOKEN")
    if tok:
        return tok
    npx = shutil.which("npx")
    if not npx:
        raise RuntimeError("set CLI_BATON_TOKEN (print it with `npx cli-baton token`)")
    out = subprocess.run([npx, "cli-baton", "token"], capture_output=True, text=True, check=True)
    return out.stdout.strip()


class Gateway:
    def __init__(self, base_url: str | None = None, token: str | None = None, timeout: float = 900):
        self.base_url = (base_url or os.environ.get("CLI_BATON_URL") or "http://127.0.0.1:4100").rstrip("/")
        self.token = token or _default_token()
        self.timeout = timeout

    def _req(self, method: str, path: str, body: dict | None = None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base_url + path, data=data, method=method, headers={"authorization": f"Bearer {self.token}", "content-type": "application/json"})
        try:
            return urllib.request.urlopen(req, timeout=self.timeout)
        except urllib.error.HTTPError as e:
            try:
                payload = json.loads(e.read().decode() or "{}")
            except ValueError:
                payload = {}
            raise GatewayError(e.code, payload) from None

    def _body(self, model, input, schema, validate, session_id, budget, timeout_ms, temperature, max_tokens, stream=False):
        messages = [{"role": "user", "content": input}] if isinstance(input, str) else list(input)
        body: dict[str, Any] = {"model": model, "messages": messages, "stream": stream}
        if schema is not None:
            body["response_format"] = {"type": "json_schema", "json_schema": {"name": "output", "schema": schema}}
        if validate is not None:
            body["x_validate"] = validate
        if session_id is not None:
            body["x_session_id"] = session_id
        if budget is not None:
            body["x_budget"] = budget
        if timeout_ms is not None:
            body["x_timeout_ms"] = timeout_ms
        if temperature is not None:
            body["temperature"] = temperature
        if max_tokens is not None:
            body["max_tokens"] = max_tokens
        return body

    def run(self, model: str, input, *, schema=None, validate=None, session_id=None, budget=None, timeout_ms=None, temperature=None, max_tokens=None) -> RunResult:
        with self._req("POST", "/v1/chat/completions", self._body(model, input, schema, validate, session_id, budget, timeout_ms, temperature, max_tokens)) as r:
            j = json.loads(r.read().decode())
        text = j["choices"][0]["message"]["content"]
        g = j.get("x_gateway", {})
        data = json.loads(text) if schema is not None else None
        return RunResult(text=text, target=g.get("target"), model=g.get("model"), data=data, session_id=g.get("session_id"), handoff=g.get("handoff"), attempts=g.get("attempts", []), usage=j.get("usage", {}), raw=j)

    def stream(self, model: str, input, **kw) -> Iterator[str]:
        body = self._body(model, input, kw.get("schema"), kw.get("validate"), kw.get("session_id"), kw.get("budget"), kw.get("timeout_ms"), kw.get("temperature"), kw.get("max_tokens"), stream=True)
        with self._req("POST", "/v1/chat/completions", body) as r:
            for raw in r:
                line = raw.decode().strip()
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    return
                ev = json.loads(data)
                if "error" in ev:
                    raise GatewayError(502, ev)
                delta = ev["choices"][0]["delta"].get("content")
                if delta:
                    yield delta

    def status(self) -> dict:
        with self._req("GET", "/status") as r:
            return json.loads(r.read().decode())

    def models(self) -> list[str]:
        with self._req("GET", "/v1/models") as r:
            return [m["id"] for m in json.loads(r.read().decode())["data"]]

    def session(self, session_id: str) -> dict:
        with self._req("GET", f"/v1/sessions/{urllib.request.quote(session_id)}") as r:
            return json.loads(r.read().decode())
