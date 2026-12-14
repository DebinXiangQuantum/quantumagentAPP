"""chemflow_run_molecule 工具（任意分子 + 按用户缓存）单元测试。"""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

from qap.agents.chemflow_native import is_coordinate_spec, resolve_preset
from qap.agents.tools import PlatformTools, ToolContext
from qap.core.ids import IdGenerator


def test_resolve_preset_and_aliases():
    name, coords, charge, max_orb = resolve_preset("水")
    assert name == "h2o" and charge == 0 and max_orb == 3
    assert resolve_preset("nh3")[2] == 0
    assert resolve_preset("heh")[2] == 1
    assert resolve_preset("不存在的分子") is None


def test_is_coordinate_spec():
    assert is_coordinate_spec("H 0 0 0; H 0 0 0.74") is True
    assert is_coordinate_spec("h2o") is False
    assert is_coordinate_spec("O 0 0 0 H 0 1 0 H 0 -1 0") is True


def _record(run_id, **kw):
    return {
        "run_id": run_id, "tenant_id": kw.get("tenant_id", "demo"),
        "formula": kw.get("formula", "H₂O"), "charge": kw.get("charge", 0),
        "basis": kw.get("basis", "sto-3g"),
        "active": kw.get("active", {"n_elec": 2, "n_orb": 2}),
        "decision": "stop", "reason": "use classical",
        "duration_s": 12.3, "created": "2026-11-10T00:00:00Z",
        "vqe": {"ok": True, "n_qubits": 6, "n_gates": 120, "vqe_energy": -75.0,
                "fci_energy": -75.0, "correlation_recovered": 1.0, "converged": True,
                "circuit": {"qubits": 6, "operations": []},
                "sampling": {"ok": True, "measured_energy_hartree": -75.0}},
        "scan": {"series": [{"distance_angstrom": 1.0}]},
        "cost_curve": {"ok": True},
    }


class _FakeNative:
    def __init__(self, existing=None, geo=None):
        self.calls = []
        self.store = dict(existing or {})  # (tenant, run_id) -> record
        self.geo = geo

    async def geometry(self, **kwargs):
        self.calls.append(("geometry", kwargs))
        return self.geo or {"ok": False, "error": "no geometry"}

    def find_run(self, tenant_id, run_id):
        return self.store.get((tenant_id, run_id))

    async def run_molecule(self, **kwargs):
        self.calls.append(("run", kwargs))
        rec = _record(kwargs["run_id"], tenant_id=kwargs["tenant_id"],
                      basis=kwargs["basis"],
                      active={"n_elec": kwargs["active_elec"], "n_orb": kwargs["active_orb"]})
        self.store[(kwargs["tenant_id"], kwargs["run_id"])] = rec
        return rec


def _tools(native):
    dummy = SimpleNamespace()
    return PlatformTools(IdGenerator(), dummy, dummy, dummy, lambda: [], native=native)


def _ctx(agent_id="chemflow", tenant_id="demo"):
    return ToolContext(conversation_id="c1", tenant_id=tenant_id, agent_id=agent_id,
                       message_id="m1", run_key="r1")


def _call(tools, args, ctx=None):
    ctx = ctx or _ctx()
    return json.loads(asyncio.run(tools.execute(ctx, "chemflow_run_molecule", json.dumps(args))))


def test_preset_default_n_orb_and_view():
    native = _FakeNative()
    out = _call(_tools(native), {"molecule": "h2o"})
    # 缺省两电子口径：CAS(2,3) → 6 比特，run_id 带电子数
    assert out["status"] == "ok" and out["run_id"] == "h2o_n3e2"
    assert out["view"]["hash"] == "#/trajectories?run=h2o_n3e2"
    assert out["vqe"]["sampling_ok"] is True


def test_explicit_n_orb_clamped_to_molecule_cap():
    out = _call(_tools(_FakeNative()), {"molecule": "n2", "n_orb": 99})
    # 两电子口径：14 个电子冻结 12 个（6 个闭壳芯），STO-3G 共 10 个轨道 → n_orb ≤ 4
    assert out["run_id"] == "n2_n4e2"
    assert out["active"]["n_orb"] == 4
    assert "调整为 4" in (out["n_orb_note"] or "")


def test_unknown_name_runs_via_smiles_geometry():
    geo = {"ok": True, "atoms": "C 0 0 0; C 0 0 1.5; O 0 0 2.9",
           "name": "ethanol", "formula": "C2H6O", "charge": 0, "n_atoms": 9,
           "source": "SMILES → RDKit"}
    native = _FakeNative(geo=geo)
    out = _call(_tools(native), {"molecule": "乙醇"})
    assert out["status"] == "ok"
    assert out["run_id"].startswith("c2h6o_n")
    assert "RDKit" in out["geometry_source"]
    assert any(c[0] == "geometry" for c in native.calls)


def test_smiles_argument_supported():
    geo = {"ok": True, "atoms": "C 0 0 0; O 0 0 1.2", "name": "CCO",
           "formula": "C2H6O", "charge": 0, "n_atoms": 9, "source": "user SMILES"}
    out = _call(_tools(_FakeNative(geo=geo)), {"molecule": "某某", "smiles": "CCO"})
    assert out["status"] == "ok"


def test_cached_when_tenant_already_has_run():
    native = _FakeNative()
    tools = _tools(native)
    first = _call(tools, {"molecule": "h2o"})
    assert first["status"] == "ok"
    second = _call(tools, {"molecule": "h2o"})
    assert second["status"] == "cached"
    # 只有一次真跑
    runs = [c for c in native.calls if c[0] == "run"]
    assert len(runs) == 1


def test_force_reruns_even_if_cached():
    native = _FakeNative()
    tools = _tools(native)
    _call(tools, {"molecule": "h2o"})
    out = _call(tools, {"molecule": "h2o", "force": True})
    assert out["status"] == "ok"
    runs = [c for c in native.calls if c[0] == "run"]
    assert len(runs) == 2


def test_cache_is_per_tenant():
    native = _FakeNative()
    tools = _tools(native)
    a = _call(tools, {"molecule": "h2o"}, _ctx(tenant_id="demo"))
    b = _call(tools, {"molecule": "h2o"}, _ctx(tenant_id="alice"))
    assert a["status"] == "ok" and b["status"] == "ok"  # 不同用户各自真跑
    runs = [c for c in native.calls if c[0] == "run"]
    assert len(runs) == 2


def test_rejects_non_chemflow_agent():
    out = _call(_tools(_FakeNative()), {"molecule": "h2o"}, _ctx(agent_id="orchestrator"))
    assert out["error"] == "validation_failed"


def test_compact_vqe_keeps_minimal_circuit():
    """裁剪 VQE 结果时保留「抗噪最小等价线路」及其门数/来源说明。"""
    from qap.agents.chemflow_native import ChemFlowNative

    native = object.__new__(ChemFlowNative)  # 不走 discover，只用纯函数
    vqe = {
        "ok": True,
        "n_qubits": 4,
        "n_params": 3,
        "circuit": {"qubits": 4, "operations": [{"gate": "X", "targets": [0]}] * 81},
        "circuit_kind": "uccsd-ansatz",
        "circuit_note": "UCCSD 变分拟设本体导出 81 个门",
        "circuit_min": {"qubits": 4, "operations": [{"gate": "RY", "targets": [1], "theta": 0.1}] * 6},
        "circuit_min_note": "抗噪最小等价线路（sparse-exact，保真度 1.000000）",
        "circuit_min_gates": 6,
        "circuit_metrics": [{"tag": "uccsd-ansatz", "gates": 81, "two_qubit": 33}],
    }
    out = native._compact_vqe(vqe)
    assert out["n_gates"] == 81
    assert len(out["circuit_min"]["operations"]) == 6
    assert out["circuit_min_gates"] == 6
    assert "最小等价" in out["circuit_min_note"]
    assert out["circuit_metrics"][0]["two_qubit"] == 33


def test_chemflow_run_molecule_attaches_molecule_card():
    """「涉及分子即有结构卡片」：ChemFlow 结果挂 molecule 产物（xyz + 能量 + run_id）。"""
    native = _FakeNative()
    ctx = _ctx()
    out = json.loads(asyncio.run(
        _tools(native).execute(ctx, "chemflow_run_molecule", json.dumps({"molecule": "h2o"}))
    ))
    cards = [a for a in ctx.pending_artifacts if a.type == "molecule"]
    assert len(cards) == 1
    payload = cards[0].payload
    assert payload["format"] == "xyz"
    assert "O 0 0 0" in payload["content"]
    assert payload["energy_hartree"] == -75.0
    assert payload["run_id"] == out["run_id"]


def test_chemflow_run_molecule_emits_three_cards():
    """一次分子计算 → 三张卡片：结构 + 计算结果 + 代码。"""
    native = _FakeNative()
    ctx = _ctx()
    out = json.loads(asyncio.run(
        _tools(native).execute(ctx, "chemflow_run_molecule", json.dumps({"molecule": "h2o"}))
    ))
    types = [a.type for a in ctx.pending_artifacts]
    assert types == ["molecule", "result", "code"]

    result = ctx.pending_artifacts[1].payload
    labels = [m["label"] for m in result["metrics"]]
    assert "VQE 能量" in labels and "基组" in labels
    assert result["energy_hartree"] == -75.0
    assert result["run_id"] == out["run_id"]

    code = ctx.pending_artifacts[2].payload
    assert code["language"] == "python"
    assert "pyscf" in code["code"] and "gto.M" in code["code"]


def test_chemflow_run_molecule_cached_also_emits_three_cards():
    native = _FakeNative()
    ctx = _ctx()
    asyncio.run(_tools(native).execute(ctx, "chemflow_run_molecule", json.dumps({"molecule": "h2o"})))
    ctx2 = _ctx()
    asyncio.run(_tools(native).execute(ctx2, "chemflow_run_molecule", json.dumps({"molecule": "h2o"})))
    assert [a.type for a in ctx2.pending_artifacts] == ["molecule", "result", "code"]
    notes = ctx2.pending_artifacts[1].payload["metrics"]
    assert any(m["label"] == "结果来源" and "复用" in str(m["value"]) for m in notes)
