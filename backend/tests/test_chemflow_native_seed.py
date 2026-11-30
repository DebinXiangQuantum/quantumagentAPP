"""ChemFlow 分子轨迹：租户隔离 + 首次访问注入示例分子（种子副本）。

背景（用户实测反馈）：登录的是注册账户（``u-*`` 租户），而示例分子记录存在
``demo`` 租户下 —— 页面因此空白。规则：每个账户首次打开时**复制**一份示例
分子（改写 tenant_id），之后只读写自己的目录；「清空旧记录」后写 ``.seeded``
标记，不再自动注入。

覆盖（AGENTS.md §2）：
1. 不变量：副本条数 = 种子条数；tenant_id 全部改写为本租户；demo 自身不受影响；
2. 非法/边界：种子目录缺失 → 不复制且**不写标记**（种子出现后仍能注入）；
3. 负样本：清空后再次 list 不会把示例塞回来；其他租户互不影响；
4. 可观察行为：``.seeded`` 标记落盘、list_runs 只返回本租户记录。
"""

from __future__ import annotations

import json
from pathlib import Path

from qap.agents.chemflow_native import ChemFlowNative


def _native(output_dir: Path) -> ChemFlowNative:
    """构造只用到 output_dir 的实例（不触网、不需要 bundled 运行时）。"""
    obj = ChemFlowNative.__new__(ChemFlowNative)
    obj._output_dir = output_dir
    return obj


def _seed(native: ChemFlowNative, run_ids=("h2_n2e2", "h2o_n6e8")) -> None:
    seed_dir = native.output_dir / "native" / ChemFlowNative.SEED_TENANT
    seed_dir.mkdir(parents=True, exist_ok=True)
    for rid in run_ids:
        (seed_dir / f"{rid}.json").write_text(
            json.dumps({"run_id": rid, "tenant_id": "demo", "formula": "X"}), encoding="utf-8")


def test_first_list_clones_seed_into_tenant(tmp_path):
    native = _native(tmp_path)
    _seed(native)
    rows = native.list_runs("u-abc")
    assert len(rows) == 2
    assert {r["tenant_id"] for r in rows} == {"u-abc"}
    assert {r["run_id"] for r in rows} == {"h2_n2e2", "h2o_n6e8"}
    # 种子目录保持原样（demo 自己的记录不能被改写 tenant_id）
    assert all(r["tenant_id"] == "demo" for r in native.list_runs("demo"))
    # 标记落盘 → 再次调用不再重复复制
    assert (tmp_path / "native/u-abc/.seeded").is_file()


def test_missing_seed_does_not_mark_tenant(tmp_path):
    native = _native(tmp_path)
    assert native.list_runs("u-new") == []
    # 未写标记：等种子生成后仍可注入
    assert not (tmp_path / "native/u-new/.seeded").is_file()
    _seed(native)
    assert len(native.list_runs("u-new")) == 2


def test_clear_then_list_does_not_reseed(tmp_path):
    native = _native(tmp_path)
    _seed(native)
    assert len(native.list_runs("u-abc")) == 2
    assert native.clear_runs("u-abc") == 2
    assert native.list_runs("u-abc") == []


def test_tenants_are_isolated(tmp_path):
    native = _native(tmp_path)
    _seed(native)
    native.list_runs("u-a")
    native.list_runs("u-b")
    # 删掉 u-a 的记录不影响 u-b
    native.delete_run("u-a", "h2_n2e2")
    assert {r["run_id"] for r in native.list_runs("u-a")} == {"h2o_n6e8"}
    assert len(native.list_runs("u-b")) == 2
