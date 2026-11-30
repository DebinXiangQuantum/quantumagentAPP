"""采样 shots 预算（组-shot 总量反推）单元测试。"""

from __future__ import annotations

import pytest

from qap.agents.chemflow_native import shot_budget


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    monkeypatch.delenv("QAP_CHEMFLOW_SAMPLE_GROUP_SHOTS", raising=False)


def test_small_circuit_gets_many_shots():
    """两电子小分子的项数很少 → 每组拿到上限 400k shots，误差压到 0.x mHa。"""
    assert shot_budget(4, 15) == 400_000


def test_shots_scale_down_with_term_count():
    many = shot_budget(12, 1819)
    few = shot_budget(6, 50)
    assert many < few
    assert few == 400_000            # 小分子拿到每组上限
    assert 8_000 <= many <= 40_000   # 大线路仍保底 8000 shots


def test_total_group_shots_near_budget():
    terms = 4000                      # 足够大，不会被上限夹住
    shots = shot_budget(8, terms)
    assert 2e7 <= shots * terms <= 8e7


def test_budget_env_override(monkeypatch):
    monkeypatch.setenv("QAP_CHEMFLOW_SAMPLE_GROUP_SHOTS", "2000000")
    assert shot_budget(6, 100) == 20_000


def test_bad_env_falls_back(monkeypatch):
    monkeypatch.setenv("QAP_CHEMFLOW_SAMPLE_GROUP_SHOTS", "abc")
    assert 8000 <= shot_budget(6, 100) <= 400_000
