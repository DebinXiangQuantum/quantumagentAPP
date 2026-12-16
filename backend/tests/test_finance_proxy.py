"""量子金融平台同源代理（v1.29）：/quantumFinance/ 与 /janus/ 转发到上游。"""
from __future__ import annotations

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from qap.api import finance_proxy


def _client(handler, monkeypatch) -> TestClient:
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        finance_proxy,
        "_make_client",
        lambda: httpx.AsyncClient(transport=transport, follow_redirects=False),
    )
    app = FastAPI()
    app.include_router(finance_proxy.router)
    return TestClient(app)


def test_quantum_finance_index_and_assets_pass_through(monkeypatch):
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        if request.url.path == "/quantumFinance/":
            return httpx.Response(200, text="<html>finance</html>", headers={"content-type": "text/html"})
        return httpx.Response(200, content=b"asset", headers={"content-type": "application/javascript"})

    client = _client(handler, monkeypatch)
    r = client.get("/quantumFinance/")
    assert r.status_code == 200
    assert "finance" in r.text
    assert seen[0].endswith("/quantumFinance/")

    r2 = client.get("/quantumFinance/assets/index.js")
    assert r2.status_code == 200
    assert r2.content == b"asset"
    assert seen[1].endswith("/quantumFinance/assets/index.js")


def test_quantum_finance_without_slash_redirects(monkeypatch):
    client = _client(lambda request: httpx.Response(500), monkeypatch)
    r = client.get("/quantumFinance", follow_redirects=False)
    assert r.status_code == 307
    assert r.headers["location"] == "/quantumFinance/"


def test_janus_api_proxy_keeps_query_and_body(monkeypatch):
    captured: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["method"] = request.method
        captured["body"] = request.content
        captured["auth"] = request.headers.get("authorization")
        return httpx.Response(200, json={"returnCode": 0, "result": {"ok": True}})

    client = _client(handler, monkeypatch)
    r = client.post(
        "/janus/stock-data/query?page=2",
        json={"code": "600000"},
        headers={"Authorization": "Bearer abc"},
    )
    assert r.status_code == 200
    assert r.json()["result"]["ok"] is True
    assert "page=2" in str(captured["url"])
    assert captured["method"] == "POST"
    assert b"600000" in captured["body"]  # type: ignore[operator]
    assert captured["auth"] == "Bearer abc"


def test_upstream_error_returns_502(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("boom")

    client = _client(handler, monkeypatch)
    r = client.get("/janus/stock-data/status")
    assert r.status_code == 502
    assert "量子金融" in r.json()["detail"]
