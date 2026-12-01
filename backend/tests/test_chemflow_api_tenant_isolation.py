"""HTTP 层：分子轨迹 / 真机历史的租户隔离（每个用户只看自己的运行记录）。

用户诉求：分子流水线轨迹不应所有用户都共享可见，只能看到自己跑的。
这里用真实 ``ChemFlowNative`` / ``ChemFlowQpu`` 落盘到 tmp_path，通过依赖覆盖
换租户身份，验证：
1. 租户 A 写入的记录，租户 B 的列表接口拿不到（返回空）；
2. 未跑过任何东西的新租户拿到空列表（不再注入示例副本）；
3. 跨租户按 run_id 取详情 → 404（不泄漏存在性）。
"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from qap.agents.chemflow_native import ChemFlowNative
from qap.api.deps import get_state, require_tenant
from qap.api.routers import chemflow as chemflow_router
from qap.core.errors import QapError
from qap.api.errors import qap_error_handler
from qap.tenancy.service import TenantContext
from qap.core.config import TenantConfig


def _native(output_dir: Path) -> ChemFlowNative:
    obj = ChemFlowNative.__new__(ChemFlowNative)
    obj._output_dir = output_dir
    return obj


def _write_run(native: ChemFlowNative, tenant_id: str, run_id: str) -> None:
    directory = native.output_dir / "native" / tenant_id
    directory.mkdir(parents=True, exist_ok=True)
    (directory / f"{run_id}.json").write_text(
        json.dumps({"run_id": run_id, "tenant_id": tenant_id, "formula": "H2"}),
        encoding="utf-8",
    )


def _client(state, tenant_id: str) -> TestClient:
    app = FastAPI()
    app.include_router(chemflow_router.router, prefix="/api/v1")
    app.add_exception_handler(QapError, qap_error_handler)
    tenant = TenantContext(TenantConfig(
        id=tenant_id, name=tenant_id, api_key="k",
        max_concurrent_tasks=1, max_messages_per_day=10,
    ))
    app.dependency_overrides[get_state] = lambda: state
    app.dependency_overrides[require_tenant] = lambda: tenant
    return TestClient(app, raise_server_exceptions=False)


def _state(output_dir: Path):
    return SimpleNamespace(
        chemflow_native=_native(output_dir), chemflow_qpu=None, chemflow_skills=None,
    )


def test_molecule_list_only_returns_own_tenant(tmp_path):
    state = _state(tmp_path)
    _write_run(state.chemflow_native, "u-a", "h2_n2e2")

    rows_a = _client(state, "u-a").get("/api/v1/chemflow/molecules").json()
    assert [r["run_id"] for r in rows_a] == ["h2_n2e2"]

    # 新租户：看不到别人的记录，也没有示例副本注入
    assert _client(state, "u-b").get("/api/v1/chemflow/molecules").json() == []
    assert not (tmp_path / "native/u-b/.seeded").exists()


def test_molecule_detail_cross_tenant_is_404(tmp_path):
    state = _state(tmp_path)
    _write_run(state.chemflow_native, "u-a", "h2_n2e2")

    assert _client(state, "u-a").get("/api/v1/chemflow/molecules/h2_n2e2").status_code == 200
    assert _client(state, "u-b").get("/api/v1/chemflow/molecules/h2_n2e2").status_code == 404
