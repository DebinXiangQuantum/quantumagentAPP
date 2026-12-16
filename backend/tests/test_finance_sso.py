"""量子金融 SSO（v1.30）：平台登录用户自动换取/开通上游量子金融会话。"""
from __future__ import annotations

import json
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from qap.api import finance_proxy, finance_sso
from qap.api.deps import get_state, require_principal
from qap.auth.service import AuthPrincipal


class _Principal(AuthPrincipal):
    pass


@pytest.fixture(autouse=True)
def _clear_cache():
    finance_sso._TOKEN_CACHE.clear()
    yield
    finance_sso._TOKEN_CACHE.clear()


def _principal(user_id: str = "u-1", username: str = "alice@example.com") -> AuthPrincipal:
    return AuthPrincipal(
        user_id=user_id,
        username=username,
        display_name="Alice",
        tenant_id="t-1",
        expires_at="2099-01-01T00:00:00Z",
    )


def _client(handler, monkeypatch, tmp_path, principal: AuthPrincipal | None = None):
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        finance_proxy,
        "_make_client",
        lambda: httpx.AsyncClient(transport=transport, follow_redirects=False),
    )
    store = finance_sso.FinanceSsoStore(tmp_path / "finance_sso_accounts.json")
    state = SimpleNamespace(finance_sso_store=store)
    app = FastAPI()
    app.include_router(finance_sso.router)
    app.dependency_overrides[require_principal] = lambda: principal or _principal()
    app.dependency_overrides[get_state] = lambda: state
    return TestClient(app), store


def test_first_visit_registers_then_logs_in_and_persists_account(monkeypatch, tmp_path):
    seen: list[tuple[str, dict]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content or b"{}")
        seen.append((request.url.path, body))
        if request.url.path == "/janus/user/register":
            return httpx.Response(200, json={"returnCode": 0, "result": True})
        if request.url.path == "/janus/user/login":
            return httpx.Response(
                200,
                json={
                    "returnCode": 0,
                    "result": {
                        "token": "jwt-1",
                        "user": {"id": 7, "username": body["username"], "role": "USER"},
                    },
                },
            )
        return httpx.Response(404)

    client, store = _client(handler, monkeypatch, tmp_path)
    r = client.post("/finance/session")
    assert r.status_code == 200
    assert r.json()["token"] == "jwt-1"
    assert r.json()["user"]["username"].startswith("qap_")

    paths = [p for p, _ in seen]
    assert paths == ["/janus/user/register", "/janus/user/login"]
    uname = seen[0][1]["username"]
    assert uname == finance_sso.derive_username("u-1")
    assert seen[0][1]["email"] == "alice@example.com"
    # 账号映射落盘（私有数据目录），密码不弱于默认策略
    saved = store.get("u-1")
    assert saved is not None and saved["username"] == uname and len(saved["password"]) == 20


def test_second_call_uses_cached_token(monkeypatch, tmp_path):
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if request.url.path == "/janus/user/register":
            return httpx.Response(200, json={"returnCode": 0, "result": True})
        return httpx.Response(
            200, json={"returnCode": 0, "result": {"token": "jwt-1", "user": {"username": "qap_x"}}}
        )

    client, _ = _client(handler, monkeypatch, tmp_path)
    assert client.post("/finance/session").status_code == 200
    n = len(calls)
    assert client.post("/finance/session").status_code == 200
    assert len(calls) == n  # 命中进程内缓存，不再打上游


def test_existing_account_only_logs_in(monkeypatch, tmp_path):
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.path)
        return httpx.Response(
            200, json={"returnCode": 0, "result": {"token": "jwt-2", "user": {"username": "qap_existing"}}}
        )

    client, store = _client(handler, monkeypatch, tmp_path)
    store.put("u-1", {"username": "qap_existing", "password": "pw"})
    r = client.post("/finance/session")
    assert r.status_code == 200 and r.json()["token"] == "jwt-2"
    assert seen == ["/janus/user/login"]


def test_upstream_unreachable_returns_502(monkeypatch, tmp_path):
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("boom")

    client, _ = _client(handler, monkeypatch, tmp_path)
    r = client.post("/finance/session")
    assert r.status_code == 502
    assert "量子金融" in r.json()["detail"]


def test_derive_username_matches_upstream_rules():
    name = finance_sso.derive_username("user-abc")
    assert 4 <= len(name) <= 20
    assert name.replace("_", "").isalnum() and name.isascii()
