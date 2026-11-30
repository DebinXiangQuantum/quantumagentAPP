"""各电路变体（ansatz/min/lean）**各自**采样 + 同电路复用 的单元测试。

覆盖：
- 不变量：每条不同线路都真实采样一次；相同线路复用（不重复采样）；
- 可观察行为：返回结构含 ansatz/min/lean，reused_from 正确指向被复用变体；
- 负样本：某线路采样失败时该行 ok=False 且带 error，不影响其它行。
"""
from __future__ import annotations

import pytest

from qap.agents.chemflow_native import ChemFlowNative

_ALL = [{"gate": "X", "targets": [0]}]
_RELEAN = [{"gate": "RY", "targets": [0], "theta": 0.3}]


def _samp(energy: float) -> dict:
    return {
        "ok": True, "measured_energy_hartree": energy, "energy_stderr_hartree": 1e-4,
        "hf_state_probability": 0.9, "delta_vs_vqe": energy + 1.0,
        "node_id": "gpu-a100-0", "device": "cupy", "shots": 100,
    }


@pytest.mark.asyncio
async def test_variants_sample_each_distinct_circuit_and_reuse_identical(monkeypatch):
    native = object.__new__(ChemFlowNative)
    calls: list[int] = []

    async def fake_sample_row(*, circuit, pauli_terms, prepared, vqe, shots,
                              state_vector, with_counts=False):
        calls.append(len(circuit.get("operations") or []))
        # 按门数给不同能量，便于断言“各自结果”
        return _samp(-1.0 - 0.01 * len(circuit.get("operations") or []))

    monkeypatch.setattr(native, "_sample_row", fake_sample_row)

    vqe = {
        "circuit": {"qubits": 1, "operations": _ALL},
        "circuit_min": {"qubits": 1, "operations": _ALL},      # 与 ansatz 逐门相同 → 复用
        "circuit_lean": {"qubits": 1, "operations": _RELEAN},  # 不同 → 新采样
        "hf_energy": 0.0, "fci_energy": -1.0, "vqe_energy": -1.0,
        "prepared": {},
    }
    out = await native._sample_all_variants(
        vqe, pauli_terms=[], shots=100, state_vector=None,
        ansatz_sampling=_samp(-1.5),
    )
    # 三条线路都在；仅 lean 因不同而真正触发一次采样
    assert set(out) == {"ansatz", "min", "lean"}
    assert len(calls) == 1
    assert out["min"]["reused_from"] == "ansatz"
    assert out["lean"]["ok"] and out["lean"]["gate_count"] == 1
    # 各自能量不同（lean 用的是它自己那条线路的结果）
    assert out["lean"]["measured_energy_hartree"] != out["ansatz"]["measured_energy_hartree"]


@pytest.mark.asyncio
async def test_variant_sampling_failure_isolated(monkeypatch):
    native = object.__new__(ChemFlowNative)

    async def boom(**kwargs):
        raise Exception("gpu down")

    # 用真实 _sample_row 包装失败：_sample_all_variants 内部捕获 ValidationFailed，
    # 这里直接改抛 ValidationFailed 以验证失败被隔离到该行。
    from qap.core.errors import ValidationFailed

    async def fail(**kwargs):
        raise ValidationFailed("gpu down")

    monkeypatch.setattr(native, "_sample_row", fail)
    vqe = {
        "circuit": {"qubits": 1, "operations": _ALL},
        "circuit_lean": {"qubits": 1, "operations": _RELEAN},
        "hf_energy": 0.0, "fci_energy": -1.0, "vqe_energy": -1.0,
        "prepared": {},
    }
    out = await native._sample_all_variants(
        vqe, pauli_terms=[], shots=100, state_vector=None,
        ansatz_sampling=_samp(-1.0),
    )
    assert out["ansatz"]["ok"] is True
    assert out["lean"]["ok"] is False and "gpu down" in out["lean"]["error"]
