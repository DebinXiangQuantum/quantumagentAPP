"""v1.11 租户私有渠道：普通用户自建 API Key，按租户隔离。"""

from __future__ import annotations

import pytest

from qap.api.routers.models import (
    MyChannelInput,
    delete_my_model,
    list_my_models,
    list_selector_models,
    put_my_model,
)
from qap.api.state import build_app_state, tenant_ref
from qap.tenancy.model_store import TenantModelStore
from tests.test_api_integration import make_test_config


@pytest.fixture()
def state(tmp_path):
    st = build_app_state(make_test_config())
    st.tenant_model_store = TenantModelStore(tmp_path / "tenant_models.json")
    yield st


def _tenant(state, tid: str):
    return state.tenants.authenticated_context(tid)


def _payload(**over) -> MyChannelInput:
    data = dict(provider="openai", model="glm-4.6",
                base_url="https://open.bigmodel.cn/api/paas/v4",
                api_key_inline="sk-tenant-secret")
    data.update(over)
    return MyChannelInput(**data)


class TestTenantChannels:
    async def test_put_persists_and_registers_provider(self, state) -> None:
        view = await put_my_model("my-glm", _payload(), _tenant(state, "demo"), state)
        assert view["ref"] == "my-glm"
        assert view["model_ref"] == tenant_ref("demo", "my-glm")
        assert view["has_api_key"] is True
        # provider 已注册（命名空间键）
        assert tenant_ref("demo", "my-glm") in state.providers
        # 持久化
        assert "my-glm" in state.tenant_model_store.tenant("demo")

    async def test_isolation_between_tenants(self, state) -> None:
        await put_my_model("demo-only", _payload(), _tenant(state, "demo"), state)
        demo = await list_my_models(_tenant(state, "demo"), state)
        other = await list_my_models(_tenant(state, "other"), state)
        assert {m["ref"] for m in demo["models"]} == {"demo-only"}
        assert other["models"] == []

    async def test_selector_includes_namespaced_tenant_channel(self, state) -> None:
        await put_my_model("mine", _payload(), _tenant(state, "demo"), state)
        listing = await list_selector_models(_tenant(state, "demo"), state)
        refs = {m["ref"] for m in listing["models"]}
        assert tenant_ref("demo", "mine") in refs
        # 其它租户看不到
        other = await list_selector_models(_tenant(state, "other"), state)
        assert tenant_ref("demo", "mine") not in {m["ref"] for m in other["models"]}

    async def test_delete_removes_provider_and_store(self, state) -> None:
        await put_my_model("tmp", _payload(), _tenant(state, "demo"), state)
        await delete_my_model("tmp", _tenant(state, "demo"), state)
        assert tenant_ref("demo", "tmp") not in state.providers
        assert "tmp" not in state.tenant_model_store.tenant("demo")
        assert {m["ref"] for m in (await list_my_models(_tenant(state, "demo"), state))["models"]} == set()

    async def test_requires_key_source(self, state) -> None:
        from qap.core.errors import ValidationFailed

        with pytest.raises(ValidationFailed):
            await put_my_model(
                "nokey",
                MyChannelInput(provider="openai", model="x", base_url="http://x/v1"),
                _tenant(state, "demo"), state,
            )

    async def test_delete_unknown_404(self, state) -> None:
        from qap.core.errors import NotFoundError

        with pytest.raises(NotFoundError):
            await delete_my_model("ghost", _tenant(state, "demo"), state)
