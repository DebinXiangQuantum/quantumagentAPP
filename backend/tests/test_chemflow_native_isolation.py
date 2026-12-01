"""ChemFlow 分子轨迹：严格按租户隔离，新账户不会看到别人的运行记录。

背景（用户实测反馈）：此前每个新账户首次打开「分子轨迹」页时，会把 ``demo``
租户的示例分子**复制**一份到自己的目录，导致所有人打开都看到同一批「不是自己跑的」
流水线轨迹。用户要求：**只能看到自己实际运行过的记录**，别人的（含示例）一条都不显示。

覆盖（AGENTS.md §2）：
1. 不变量：新租户 list_runs 为空，即使种子租户有任何记录；
2. 可观察行为：不会落 ``.seeded`` 标记（不再有注入逻辑）；
3. 负样本：跨租户 get_run / delete_run 一律 404（不泄漏存在性）；
4. 正向：自己写入的记录（tenant_id 匹配）正常可见、可删。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from qap.agents.chemflow_native import ChemFlowNative
from qap.core.errors import NotFoundError


def _native(output_dir: Path) -> ChemFlowNative:
    """构造只用到 output_dir 的实例（不触网、不需要 bundled 运行时）。"""
    obj = ChemFlowNative.__new__(ChemFlowNative)
    obj._output_dir = output_dir
    return obj


def _write_run(native: ChemFlowNative, tenant_id: str, run_id: str) -> None:
    directory = native.output_dir / "native" / tenant_id
    directory.mkdir(parents=True, exist_ok=True)
    (directory / f"{run_id}.json").write_text(
        json.dumps({"run_id": run_id, "tenant_id": tenant_id, "formula": "X"}),
        encoding="utf-8",
    )


def test_new_tenant_sees_nothing_from_other_tenants(tmp_path):
    native = _native(tmp_path)
    _write_run(native, "demo", "h2_n2e2")
    _write_run(native, "u-other", "h2o_n6e8")
    # 新账户：看不到 demo/别人的记录，也不再注入示例副本
    assert native.list_runs("u-new") == []
    assert not (tmp_path / "native/u-new/.seeded").exists()
    # 各自只看自己的
    assert {r["run_id"] for r in native.list_runs("u-other")} == {"h2o_n6e8"}
    assert {r["run_id"] for r in native.list_runs("demo")} == {"h2_n2e2"}


def test_own_runs_visible_and_deletable(tmp_path):
    native = _native(tmp_path)
    _write_run(native, "u-abc", "h2_n2e2")
    assert [r["run_id"] for r in native.list_runs("u-abc")] == ["h2_n2e2"]
    native.delete_run("u-abc", "h2_n2e2")
    assert native.list_runs("u-abc") == []


def test_cross_tenant_read_and_delete_are_404(tmp_path):
    native = _native(tmp_path)
    _write_run(native, "u-a", "h2_n2e2")
    with pytest.raises(NotFoundError):
        native.get_run("u-b", "h2_n2e2")
    with pytest.raises(NotFoundError):
        native.delete_run("u-b", "h2_n2e2")
    # 原记录不受影响
    assert {r["run_id"] for r in native.list_runs("u-a")} == {"h2_n2e2"}


def test_clear_only_affects_own_tenant(tmp_path):
    native = _native(tmp_path)
    _write_run(native, "u-a", "h2_n2e2")
    _write_run(native, "u-b", "h2o_n6e8")
    assert native.clear_runs("u-a") == 1
    assert native.list_runs("u-a") == []
    assert {r["run_id"] for r in native.list_runs("u-b")} == {"h2o_n6e8"}
