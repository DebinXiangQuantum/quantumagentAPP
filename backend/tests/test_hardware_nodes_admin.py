"""v1.10 计算节点管理：host 分组、admin 增删节点、自定义节点持久化。"""

from __future__ import annotations

import pytest

from qap.api.routers.admin import (
    HardwareNodeAdminInput,
    delete_hardware_node,
    list_hardware_nodes,
    put_hardware_node,
)
from qap.api.state import build_app_state
from qap.hardware.node_store import CustomNodeStore
from qap.hardware.registry import derive_host
from tests.test_api_integration import make_test_config


def _admin():  # 端点内部不读 tenant，仅为签名占位
    """占位 admin 上下文（None 即可，端点不依赖其字段）。"""
    return None


class TestDeriveHost:
    def test_gpu_and_cpu_group_by_hardware(self) -> None:
        assert derive_host("gpu", "A100 #0", "NVIDIA A100 80GB PCIe") == "A100"
        assert derive_host("gpu", "H100 #0", "NVIDIA H100") == "H100"
        assert derive_host("cpu", "经典计算节点 #0", "EPYC 64C / 256GB") == "经典计算节点"
        assert derive_host("qpu", "QuANTA 20Q", "superconducting-transmon") == "QPU 机群"


class TestCustomNodeStore:
    def test_upsert_delete_roundtrip(self, tmp_path) -> None:
        store = CustomNodeStore(tmp_path / "n.json")
        store.upsert({"id": "gpu-x", "kind": "gpu", "name": "X"})
        store.upsert({"id": "cpu-y", "kind": "cpu", "name": "Y"})
        assert store.ids() == {"gpu-x", "cpu-y"}
        store.upsert({"id": "gpu-x", "kind": "gpu", "name": "X2"})  # 覆盖
        assert len(store.load()) == 2
        assert {n["id"] for n in store.load()} == {"gpu-x", "cpu-y"}
        store.delete("gpu-x")
        assert store.ids() == {"cpu-y"}

    def test_missing_file_returns_empty(self, tmp_path) -> None:
        assert CustomNodeStore(tmp_path / "absent.json").load() == []


class TestAdminNodeCrud:
    @pytest.fixture()
    def state(self, tmp_path):
        st = build_app_state(make_test_config())
        # 隔离持久化落点（避免写进 CWD/data）
        st.custom_node_store = CustomNodeStore(tmp_path / "nodes.json")
        yield st

    async def test_put_creates_node_under_host_and_persists(self, state) -> None:
        payload = HardwareNodeAdminInput(
            kind="gpu", name="A100 #1", model="NVIDIA A100 80GB PCIe",
            capacity=1, host="A100 服务器", exec_url="http://127.0.0.1:9012",
            vram_total_gb=80.0, ssh_key="a100_ed25519",
        )
        view = await put_hardware_node("gpu-a100-1", payload, _admin(), state)
        assert view["host"] == "A100 服务器"
        assert view["ssh_key"] == "a100_ed25519"
        assert view["exec_url"] == "http://127.0.0.1:9012"
        # 注册表即时生效 + exec 端点登记
        node = state.nodes.find("gpu-a100-1")
        assert node is not None and node.host == "A100 服务器"
        assert state.nodes.exec_endpoint("gpu-a100-1") == "http://127.0.0.1:9012"
        # 持久化到自定义节点文件
        assert state.custom_node_store.ids() == {"gpu-a100-1"}

    async def test_put_then_delete_custom_node(self, state) -> None:
        payload = HardwareNodeAdminInput(kind="cpu", name="A100 CPU", model="EPYC", capacity=4,
                                         cpu_cores=32, memory_total_gb=256.0)
        await put_hardware_node("cpu-a100-0", payload, _admin(), state)
        assert state.nodes.find("cpu-a100-0") is not None
        await delete_hardware_node("cpu-a100-0", _admin(), state)
        assert state.nodes.find("cpu-a100-0") is None
        assert state.custom_node_store.ids() == set()

    async def test_delete_base_node_conflicts(self, state) -> None:
        from qap.core.errors import ConflictError

        with pytest.raises(ConflictError):
            await delete_hardware_node("cpu-node-0", _admin(), state)

    async def test_invalid_node_rejected(self, state) -> None:
        from qap.core.errors import ValidationFailed

        # gpu 不允许 cpu_cores
        payload = HardwareNodeAdminInput(kind="gpu", name="G", model="X", capacity=1, cpu_cores=4)
        with pytest.raises(ValidationFailed):
            await put_hardware_node("gpu-bad", payload, _admin(), state)

    async def test_list_includes_host_and_base_flag(self, state) -> None:
        await put_hardware_node(
            "gpu-a100-1",
            HardwareNodeAdminInput(kind="gpu", name="A100 #1", model="NVIDIA A100", capacity=1),
            _admin(), state,
        )
        listing = await list_hardware_nodes(_admin(), state)
        by_id = {n["id"]: n for n in listing["nodes"]}
        assert by_id["gpu-a800-0"]["is_base"] is True
        assert by_id["gpu-a100-1"]["is_base"] is False
        assert "host" in by_id["gpu-a100-1"]
