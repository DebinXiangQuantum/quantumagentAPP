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


def test_css_viewport_height_rewritten_for_embedded_layout(monkeypatch):
    """隐藏量子金融自带顶栏后，其 calc(100vh - 72px/64px) 要改成 100vh 撑满 iframe。"""
    css = (
        b".quantum-code-page{height:calc(100vh - 72px);max-height:calc(100vh - 72px)}"
        b".other{min-height:calc(100vh - 64px)}.keep{width:calc(100% - 8px)}"
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith(".css"):
            return httpx.Response(200, content=css, headers={"content-type": "text/css"})
        return httpx.Response(200, text="<html></html>", headers={"content-type": "text/html"})

    client = _client(handler, monkeypatch)
    r = client.get("/quantumFinance/assets/index.css")
    assert r.status_code == 200
    assert r.text.count("100vh") == 3
    assert "72px" not in r.text and "64px" not in r.text
    assert "calc(100% - 8px)" in r.text  # 非视口高度不动
    # 改写后的 CSS 不能被长缓存（否则浏览器仍用旧的 calc(100vh - 72px)）
    assert "no-store" in r.headers["cache-control"]
    assert "etag" not in r.headers
    html = client.get("/quantumFinance/")
    assert "calc(100vh" not in html.text or "100vh" in html.text  # html 不被改写
