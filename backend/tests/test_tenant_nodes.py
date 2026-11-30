"""v1.12 租户私有节点：普通用户自带服务器，按租户隔离 + 仅 owner 可调度。"""

from __future__ import annotations

import pytest

from qap.api.routers.hardware import (
    MyNodeInput,
    delete_my_node,
    list_hardware,
    list_my_nodes,
    put_my_node,
)
from qap.api.state import build_app_state, tenant_node_id
from qap.events.bus import EventBus
from qap.hardware.allocator import Allocator
from qap.hardware.registry import NodeRegistry
from qap.core.errors import SchedulingError
from qap.domain.models import HardwareNode
from qap.tenancy.node_store import TenantNodeStore
from tests.test_api_integration import make_test_config
from tests.test_hardware import make_hardware


@pytest.fixture()
def state(tmp_path):
    st = build_app_state(make_test_config())
    st.tenant_node_store = TenantNodeStore(tmp_path / "tenant_nodes.json")
    yield st


def _tenant(state, tid):
    return state.tenants.authenticated_context(tid)


def _payload(**over) -> MyNodeInput:
    data = dict(kind="gpu", name="My A100", model="NVIDIA A100", capacity=1,
                host="A100", ssh_key="my_ed25519", exec_url="http://127.0.0.1:9100",
                vram_total_gb=80.0)
    data.update(over)
    return MyNodeInput(**data)


class TestTenantNodeEndpoints:
    async def test_put_creates_owned_node(self, state) -> None:
        view = await put_my_node("a100", _payload(), _tenant(state, "demo"), state)
        nid = tenant_node_id("demo", "a100")
        assert view["ref"] == "a100"
        assert view["node_ref"] == nid
        node = state.nodes.find(nid)
        assert node is not None and node.owner == "demo"
        assert state.nodes.exec_endpoint(nid) == "http://127.0.0.1:9100"
        assert "a100" in state.tenant_node_store.tenant("demo")

    async def test_isolation_listing(self, state) -> None:
        await put_my_node("a100", _payload(), _tenant(state, "demo"), state)
        demo = await list_my_nodes(_tenant(state, "demo"), state)
        other = await list_my_nodes(_tenant(state, "other"), state)
        assert [n["ref"] for n in demo["nodes"]] == ["a100"]
        assert other["nodes"] == []
        # /hardware 过滤：demo 看到自己节点，other 看不到
        hw_demo = await list_hardware(_tenant(state, "demo"), state)
        hw_other = await list_hardware(_tenant(state, "other"), state)
        assert tenant_node_id("demo", "a100") in {n["id"] for n in hw_demo["nodes"]}
        assert tenant_node_id("demo", "a100") not in {n["id"] for n in hw_other["nodes"]}

    async def test_delete_private_node(self, state) -> None:
        await put_my_node("a100", _payload(), _tenant(state, "demo"), state)
        nid = tenant_node_id("demo", "a100")
        await delete_my_node("a100", _tenant(state, "demo"), state)
        assert state.nodes.find(nid) is None
        assert state.tenant_node_store.tenant("demo") == {}

    async def test_admin_cannot_see_or_delete_tenant_node(self, state) -> None:
        await put_my_node("a100", _payload(), _tenant(state, "demo"), state)
        from qap.api.routers.admin import delete_hardware_node, list_hardware_nodes
        from qap.core.errors import ConflictError

        listing = await list_hardware_nodes(None, state)
        assert tenant_node_id("demo", "a100") not in {n["id"] for n in listing["nodes"]}
        with pytest.raises(ConflictError):
            await delete_hardware_node(tenant_node_id("demo", "a100"), None, state)


class TestTenantAwareAllocator:
    def _registry(self) -> NodeRegistry:
        reg = NodeRegistry(make_hardware())
        # 下线全局 gpu，只留一个 A 租户私有 gpu
        reg.set_status("gpu-0", "offline")
        reg.set_status("gpu-1", "offline")
        reg.upsert(
            HardwareNode(id="user:A:x", kind="gpu", name="X", model="A100",
                         capacity=1, status="online", owner="A"),
            simulated=True, exec_url="http://127.0.0.1:9100",
        )
        return reg

    def test_private_node_only_visible_to_owner(self) -> None:
        reg = self._registry()
        alloc = Allocator(reg, EventBus())
        assert alloc.has_online_node("gpu", "A") is True
        assert alloc.has_online_node("gpu", "B") is False
        assert alloc.has_online_node("gpu", None) is False  # 无租户只算全局

    def test_lease_isolated_by_tenant(self) -> None:
        reg = self._registry()
        alloc = Allocator(reg, EventBus())
        a = alloc.try_lease("gpu", task_id="t-1", step_id="s-1", tenant_id="A")
        assert a is not None
        # B 租户看不到该私有节点（无可用容量/节点）
        assert alloc.try_lease("gpu", task_id="t-2", step_id="s-2", tenant_id="B") is None
        with pytest.raises(SchedulingError):
            alloc.lease("gpu", task_id="t-3", step_id="s-3", tenant_id="B")
