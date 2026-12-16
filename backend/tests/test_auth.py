"""用户注册/登录与用户级会话隔离（v1.14）。

覆盖：
- 注册/登录/当前用户/退出登录的可观察 HTTP 行为；
- 密码错误与重复用户名拒绝；
- 两个注册用户各自只能列出和读取自己的会话（后端 404 隔离，非前端隐藏）。
"""

from __future__ import annotations

import asyncio
import json
import re
from datetime import datetime, timezone

import pytest
import sqlite3

from qap.auth.service import AuthService, _parse_time
from qap.auth.store import SqliteAuthStore
from qap.auth.verification import EmailVerificationConfig, EmailVerificationService
from qap.agents.tools import ToolContext
from qap.core.config import TenancyConfig, TenantConfig
from qap.tenancy.service import TenantService
from tests.test_api_integration import ClientBundle, make_test_config


class CaptureEmailSender:
    """测试用邮件发送器：保留正文，供提取验证码（不真实发信）。"""

    delivery = "test"

    def __init__(self) -> None:
        self.messages: list[tuple[str, str, str]] = []

    def send(self, to: str, subject: str, body: str) -> None:
        self.messages.append((to, subject, body))

    def last_code(self, email: str) -> str:
        for to, _subject, body in reversed(self.messages):
            if to.casefold() == email.casefold():
                match = re.search(r"(\d{6})", body)
                if match:
                    return match.group(1)
        raise AssertionError(f"no verification code sent to {email}")


@pytest.fixture()
async def auth_bundle():
    """独立内存应用束（认证测试不共享其他集成用例状态）。"""
    config = make_test_config()
    config.auth.email_verification.resend_cooldown_seconds = 0
    # 管理员白名单用于角色映射用例。
    config.auth.admin_emails = ["admin@example.com"]
    instance = ClientBundle(config)
    capture = CaptureEmailSender()
    instance.mail = capture  # type: ignore[attr-defined]
    instance.state.email_verification = EmailVerificationService(
        config.auth.email_verification, sender=capture
    )
    yield instance
    await instance.app.state.qap.shutdown()
    await instance.http.aclose()


def auth_headers(token: str) -> dict[str, str]:
    """注册/登录响应中的不透明令牌 → Bearer 头。"""
    return {"Authorization": f"Bearer {token}"}


async def request_code(bundle: ClientBundle, email: str) -> str:
    """调用 send-code 并从捕获邮件中取验证码。"""
    response = await bundle.http.post(
        "/api/v1/auth/email/send-code",
        json={"email": email, "purpose": "register"},
    )
    assert response.status_code == 202, response.text
    return bundle.mail.last_code(email)  # type: ignore[attr-defined]


def test_parse_time_accepts_legacy_datetime_values() -> None:
    """旧会话可能已从 SQLite 适配为 datetime；解析不能抛 TypeError 断 SSE。"""
    expected = datetime(2026, 11, 27, 12, 22, 37, tzinfo=timezone.utc)
    assert _parse_time(expected) == expected
    assert _parse_time(expected.isoformat()) == expected
    assert _parse_time(datetime(2026, 11, 27, 12, 22, 37)) == expected


class TestAuthApi:
    async def test_register_me_logout_roundtrip(self, auth_bundle: ClientBundle) -> None:
        response = await auth_bundle.http.post(
            "/api/v1/auth/register",
            json={"username": "alice", "password": "correct-horse-1", "display_name": "Alice"},
        )
        assert response.status_code == 201, response.text
        body = response.json()
        assert body["token"] and body["expires_at"]
        assert body["user"]["username"] == "alice"
        assert "password" not in body["user"]

        headers = auth_headers(body["token"])
        me = await auth_bundle.http.get("/api/v1/auth/me", headers=headers)
        assert me.status_code == 200
        assert me.json()["user"]["display_name"] == "Alice"

        logout = await auth_bundle.http.post("/api/v1/auth/logout", headers=headers)
        assert logout.status_code == 204
        rejected = await auth_bundle.http.get("/api/v1/auth/me", headers=headers)
        assert rejected.status_code == 401

    async def test_duplicate_and_bad_password(self, auth_bundle: ClientBundle) -> None:
        payload = {"username": "alice", "password": "correct-horse-1"}
        assert (await auth_bundle.http.post("/api/v1/auth/register", json=payload)).status_code == 201
        duplicate = await auth_bundle.http.post(
            "/api/v1/auth/register", json={**payload, "username": "ALICE"}
        )
        assert duplicate.status_code == 409
        wrong = await auth_bundle.http.post(
            "/api/v1/auth/login", json={"username": "alice", "password": "wrong-pass"}
        )
        assert wrong.status_code == 401

    async def test_registered_users_have_isolated_conversations(
        self, auth_bundle: ClientBundle
    ) -> None:
        async def register(name: str) -> dict[str, str]:
            response = await auth_bundle.http.post(
                "/api/v1/auth/register",
                json={"username": name, "password": f"{name}-password-1"},
            )
            assert response.status_code == 201, response.text
            return auth_headers(response.json()["token"])

        alice_headers = await register("alice")
        bob_headers = await register("bob")
        created = await auth_bundle.http.post(
            "/api/v1/conversations",
            json={"title": "Alice private", "agent_id": "orchestrator"},
            headers=alice_headers,
        )
        assert created.status_code == 201, created.text
        cid = created.json()["id"]

        alice_list = await auth_bundle.http.get("/api/v1/conversations", headers=alice_headers)
        bob_list = await auth_bundle.http.get("/api/v1/conversations", headers=bob_headers)
        assert [c["id"] for c in alice_list.json()] == [cid]
        assert bob_list.json() == []

        cross = await auth_bundle.http.get(f"/api/v1/conversations/{cid}", headers=bob_headers)
        assert cross.status_code == 404

    async def test_tasks_are_isolated_and_numbered_per_user(
        self, auth_bundle: ClientBundle
    ) -> None:
        async def register(name: str) -> tuple[dict[str, str], str, str]:
            response = await auth_bundle.http.post(
                "/api/v1/auth/register",
                json={"username": name, "password": f"{name}-password-1"},
            )
            assert response.status_code == 201, response.text
            token = response.json()["token"]
            headers = auth_headers(token)
            principal = auth_bundle.state.auth.resolve_token(token)
            assert principal is not None
            created = await auth_bundle.http.post(
                "/api/v1/conversations",
                json={"title": f"{name} private", "agent_id": "orchestrator"},
                headers=headers,
            )
            assert created.status_code == 201, created.text
            return headers, created.json()["id"], principal.tenant_id

        alice_headers, alice_cid, alice_tenant = await register("alice")
        bob_headers, bob_cid, bob_tenant = await register("bob")
        state = auth_bundle.state

        async def submit(name: str, conversation_id: str, tenant_id: str) -> str:
            context = ToolContext(
                conversation_id=conversation_id,
                tenant_id=tenant_id,
                agent_id="orchestrator",
                message_id="m-tool-test",
                run_key=f"{conversation_id}:m-tool-test",
            )
            result = json.loads(
                await state.tools.execute(
                    context,
                    "submit_task",
                    json.dumps({
                        "name": f"{name}-task",
                        "steps": [{"name": "classical", "kind": "classical"}],
                    }),
                )
            )
            return result["task_id"]

        assert await submit("alice", alice_cid, alice_tenant) == "t-1"
        assert await submit("bob", bob_cid, bob_tenant) == "t-1"

        for _ in range(200):
            alice = state.tasks.get("t-1", alice_tenant)
            bob = state.tasks.get("t-1", bob_tenant)
            if alice.status in ("succeeded", "failed") and bob.status in (
                "succeeded", "failed"
            ):
                break
            await asyncio.sleep(0.02)

        alice_tasks = (await auth_bundle.http.get(
            "/api/v1/tasks", headers=alice_headers
        )).json()
        bob_tasks = (await auth_bundle.http.get(
            "/api/v1/tasks", headers=bob_headers
        )).json()
        assert [task["id"] for task in alice_tasks] == ["t-1"]
        assert [task["id"] for task in bob_tasks] == ["t-1"]
        assert alice_tasks[0]["conversation_id"] == alice_cid
        assert bob_tasks[0]["conversation_id"] == bob_cid
        # 两边都有 t-1 时，Alice 读取/删除的是自己的 t-1，而不是 Bob 的。
        cross = await auth_bundle.http.get("/api/v1/tasks/t-1", headers=alice_headers)
        assert cross.status_code == 200
        assert cross.json()["conversation_id"] == alice_cid

        # Bob 的第二个任务编号是 t-2；Alice 对该 id 必须 404。
        assert await submit("bob", bob_cid, bob_tenant) == "t-2"
        for _ in range(200):
            if state.tasks.get("t-2", bob_tenant).status in ("succeeded", "failed"):
                break
            await asyncio.sleep(0.02)
        assert (await auth_bundle.http.get(
            "/api/v1/tasks/t-2", headers=alice_headers
        )).status_code == 404
        assert (await auth_bundle.http.delete(
            "/api/v1/tasks/t-2", headers=alice_headers
        )).status_code == 404

        deleted = await auth_bundle.http.delete(
            "/api/v1/tasks/t-1", headers=bob_headers
        )
        assert deleted.status_code == 204
        assert [task["id"] for task in (await auth_bundle.http.get(
            "/api/v1/tasks", headers=bob_headers
        )).json()] == ["t-2"]

        cleared = await auth_bundle.http.delete(
            "/api/v1/tasks", headers=alice_headers
        )
        assert cleared.status_code == 200, cleared.text
        assert cleared.json()["deleted_ids"] == ["t-1"]
        assert (await auth_bundle.http.get(
            "/api/v1/tasks", headers=alice_headers
        )).json() == []
        assert [task["id"] for task in (await auth_bundle.http.get(
            "/api/v1/tasks", headers=bob_headers
        )).json()] == ["t-2"]

        assert (await auth_bundle.http.delete(
            "/api/v1/tasks", headers=bob_headers
        )).json()["deleted_ids"] == ["t-2"]
        assert await submit("bob", bob_cid, bob_tenant) == "t-1"


def test_sqlite_session_survives_service_restart(tmp_path) -> None:
    """用户与会话落 SQLite；进程重建后原令牌仍能解析到同一租户。"""
    db = tmp_path / "auth.db"
    tenants_cfg = TenancyConfig(
        default_tenant="demo",
        tenants=[TenantConfig(
            id="demo", name="Demo", api_key="demo-key",
            max_concurrent_tasks=2, max_messages_per_day=100,
        )],
    )
    template = tenants_cfg.tenants[0]
    first_conn = sqlite3.connect(db)
    first = AuthService(SqliteAuthStore(first_conn), TenantService(tenants_cfg), template)
    issued = first.register("persisted-user", "password-123")
    first_conn.close()

    second_conn = sqlite3.connect(db)
    second_tenants = TenantService(tenants_cfg)
    second = AuthService(SqliteAuthStore(second_conn), second_tenants, template)
    principal = second.resolve_token(issued.token)
    assert principal is not None
    assert principal.username == "persisted-user"
    assert principal.tenant_id == issued.principal.tenant_id
    second_conn.close()


class TestEmailLogin:
    """邮箱账号：注册需邮件验证码；登录只需邮箱+密码；历史用户名仍可登录。"""

    async def test_register_requires_code_and_login_without_code(
        self, auth_bundle: ClientBundle
    ) -> None:
        email = "alice@example.com"
        # 缺少验证码 → 422
        missing = await auth_bundle.http.post(
            "/api/v1/auth/register",
            json={"email": email, "password": "correct-horse-1"},
        )
        assert missing.status_code == 422, missing.text

        code = await request_code(auth_bundle, email)
        reg = await auth_bundle.http.post(
            "/api/v1/auth/register",
            json={"email": email, "password": "correct-horse-1", "verification_code": code},
        )
        assert reg.status_code == 201, reg.text
        body = reg.json()
        assert body["user"]["email"] == email
        assert "password" not in body["user"]

        # 登录无需验证码：仅凭邮箱+密码即可。
        login = await auth_bundle.http.post(
            "/api/v1/auth/login",
            json={"email": email, "password": "correct-horse-1"},
        )
        assert login.status_code == 200, login.text
        me = await auth_bundle.http.get(
            "/api/v1/auth/me", headers=auth_headers(login.json()["token"])
        )
        assert me.status_code == 200

    async def test_wrong_and_reused_code_rejected(self, auth_bundle: ClientBundle) -> None:
        email = "eve@example.com"
        code = await request_code(auth_bundle, email)
        wrong = await auth_bundle.http.post(
            "/api/v1/auth/register",
            json={"email": email, "password": "correct-horse-1",
                  "verification_code": "000000" if code != "000000" else "111111"},
        )
        assert wrong.status_code == 422
        ok = await auth_bundle.http.post(
            "/api/v1/auth/register",
            json={"email": email, "password": "correct-horse-1", "verification_code": code},
        )
        assert ok.status_code == 201, ok.text
        # 重复邮箱注册：明确提示「已注册过」（409，先于验码拒绝）
        reused = await auth_bundle.http.post(
            "/api/v1/auth/register",
            json={"email": email, "password": "correct-horse-1", "verification_code": code},
        )
        assert reused.status_code == 409, reused.text
        assert "已注册" in reused.json()["error"]["message"]

    async def test_duplicate_email_send_code_conflict(self, auth_bundle: ClientBundle) -> None:
        email = "bob@example.com"
        code = await request_code(auth_bundle, email)
        assert (await auth_bundle.http.post(
            "/api/v1/auth/register",
            json={"email": email, "password": "correct-horse-1", "verification_code": code},
        )).status_code == 201
        dup = await auth_bundle.http.post(
            "/api/v1/auth/email/send-code",
            json={"email": "BOB@Example.com", "purpose": "register"},
        )
        assert dup.status_code == 409
        assert "已注册" in dup.json()["error"]["message"]

    async def test_invalid_email_rejected(self, auth_bundle: ClientBundle) -> None:
        bad = await auth_bundle.http.post(
            "/api/v1/auth/email/send-code",
            json={"email": "a@b", "purpose": "register"},
        )
        assert bad.status_code == 422, bad.text

    async def test_admin_email_gets_admin_role(self, auth_bundle: ClientBundle) -> None:
        email = "admin@example.com"
        code = await request_code(auth_bundle, email)
        reg = await auth_bundle.http.post(
            "/api/v1/auth/register",
            json={"email": email, "password": "correct-horse-1", "verification_code": code},
        )
        assert reg.status_code == 201, reg.text
        tenant = await auth_bundle.http.get(
            "/api/v1/tenants/me", headers=auth_headers(reg.json()["token"])
        )
        assert tenant.status_code == 200
        assert tenant.json()["role"] == "admin"

    async def test_legacy_username_still_logs_in(self, auth_bundle: ClientBundle) -> None:
        reg = await auth_bundle.http.post(
            "/api/v1/auth/register",
            json={"username": "olduser", "password": "correct-horse-1"},
        )
        assert reg.status_code == 201, reg.text
        assert reg.json()["user"]["email"] is None
        login = await auth_bundle.http.post(
            "/api/v1/auth/login",
            json={"username": "olduser", "password": "correct-horse-1"},
        )
        assert login.status_code == 200, login.text
