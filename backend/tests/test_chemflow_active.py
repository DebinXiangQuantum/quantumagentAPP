"""活性空间口径（两电子 / 价电子）单元测试。

默认口径 = **两电子**（CAS(2,n)，其余电子冻结为闭壳芯）：线路短、变分误差小，
对应用户"把分子电路恢复成两电子状态"的要求；``QAP_CHEMFLOW_ACTIVE_MODE=valence``
可切回"按真实价电子数"的化学口径。
"""

from __future__ import annotations

import pytest

from qap.agents.chemflow_active import (
    active_mode,
    choose_active_space,
    determinants,
    two_electron_orb_cap,
    uccsd_parameter_count,
)

H2O = "O 0 0 0; H 0 0.757 0.587; H 0 -0.757 0.587"
N2 = "N 0 0 0; N 0 0 1.098"
H2 = "H 0 0 0; H 0 0 0.74"
C6H6 = (
    "C -0.301817 -1.361726 -0.012130; C -1.329986 -0.419775 0.021584; "
    "C -1.028169 0.941951 0.033713; C 0.301817 1.361726 0.012122; "
    "C 1.329986 0.419775 -0.021589; C 1.028169 -0.941951 -0.033714; "
    "H -0.536967 -2.422668 -0.021574; H -2.366198 -0.746828 0.038404; "
    "H -1.829232 1.675838 0.059986; H 0.536969 2.422667 0.021570; "
    "H 2.366197 0.746832 -0.038398; H 1.829231 -1.675840 -0.059974"
)


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for key in ("QAP_CHEMFLOW_ACTIVE_MODE", "QAP_CHEMFLOW_TWO_ELECTRON_ORBITALS",
                "QAP_CHEMFLOW_PROFILE", "QAP_CHEMFLOW_QUBIT_BUDGET"):
        monkeypatch.delenv(key, raising=False)


def test_default_mode_is_two_electron():
    assert active_mode() == "two_electron"
    assert two_electron_orb_cap() == 5


def test_two_electron_default_water():
    """H₂O：STO-3G 共 7 个空间轨道，冻结 4 个芯 → CAS(2,3)，6 比特。"""
    out = choose_active_space(H2O)
    assert (out["n_elec"], out["n_orb"]) == (2, 3)
    assert out["n_qubits"] == 6
    assert out["determinants"] == determinants(3, 2) == 9
    assert out["n_params"] == uccsd_parameter_count(2, 3) == 8
    # provenance 必须写明是两电子口径、其余电子冻结为芯
    assert "两电子" in out["provenance"] and "冻结" in out["provenance"]
    assert out["source"] == "auto-two-electron"


def test_two_electron_keeps_virtual_orbital_for_h2():
    """H₂ 价层只有 1 个轨道：必须补 1 个虚轨道，否则 UCCSD 没有激发。"""
    out = choose_active_space(H2)
    assert (out["n_elec"], out["n_orb"]) == (2, 2)
    assert out["n_params"] > 0


def test_two_electron_cap_is_env_tunable(monkeypatch):
    monkeypatch.setenv("QAP_CHEMFLOW_TWO_ELECTRON_ORBITALS", "3")
    out = choose_active_space(N2)
    assert (out["n_elec"], out["n_orb"]) == (2, 3)
    assert out["n_qubits"] == 6


def test_two_electron_many_electrons_reports_frozen_core():
    out = choose_active_space(C6H6)
    assert out["n_elec"] == 2
    # 42 个电子 → 40 个（20 个闭壳轨道）冻结为芯
    assert "20" in out["provenance"]


def test_valence_mode_restores_full_valence_space(monkeypatch):
    monkeypatch.setenv("QAP_CHEMFLOW_ACTIVE_MODE", "valence")
    assert active_mode() == "valence"
    out = choose_active_space(H2O)
    assert (out["n_elec"], out["n_orb"]) == (8, 6)
    assert out["n_qubits"] == 12
    assert out["source"] == "auto-valence"


def test_unknown_mode_falls_back_to_two_electron(monkeypatch):
    monkeypatch.setenv("QAP_CHEMFLOW_ACTIVE_MODE", "nonsense")
    assert active_mode() == "two_electron"


def test_explicit_request_is_honoured_and_noted():
    out = choose_active_space(H2O, request_orb=99)
    assert out["n_orb"] == 3           # 两电子口径 + 基组容量（7−4 个冻结芯）上限
    assert out["n_elec"] == 2
    assert out["source"] == "user"
    assert any("n_orb=99" in n for n in out["notes"])


def test_low_profile_shrinks_two_electron_space(monkeypatch):
    monkeypatch.setenv("QAP_CHEMFLOW_TWO_ELECTRON_ORBITALS", "8")
    out = choose_active_space(H2O, profile="low")
    assert out["n_elec"] == 2
    assert out["n_orb"] <= out["budget"]["qubits"] // 2
