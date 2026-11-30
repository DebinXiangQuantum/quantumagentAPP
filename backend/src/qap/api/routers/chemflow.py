"""ChemFlow 技能、分子轨迹与真机运行端点。

- ``GET /api/v1/chemflow/skills``：列出可执行技能目录；
- ``GET /api/v1/chemflow/trajectories``：当前租户的历史运行摘要（按时间倒序）；
- ``GET /api/v1/chemflow/trajectories/{run_id}``：单次运行的完整轨迹（逐步）；
- ``GET/DELETE /api/v1/chemflow/molecules…``：按分子浏览 / 删除旧记录（租户隔离）；
- ``POST /api/v1/chemflow/qpu/jobs``：把某条分子轨迹的导出门电路真实提交真机；
- ``GET /api/v1/chemflow/qpu/backends``：在线 QPU 后端列表（cloud-observed）；
- ``GET/DELETE /api/v1/chemflow/qpu/jobs…``：真机运行历史（租户隔离）。

轨迹按租户隔离：不同用户只能取到自己的运行记录。运行时缺失（未引导
bundled venv）时返回空列表而不是 500。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, status
from pydantic import BaseModel, Field

from qap.api.deps import get_state, require_tenant
from qap.agents.chemflow_runtime import CHEMFLOW_AGENT_ID
from qap.agents.tools import ToolContext
from qap.api.state import AppState
from qap.core.errors import NotFoundError
from qap.tenancy.service import TenantContext

router = APIRouter(tags=["chemflow"], dependencies=[Depends(require_tenant)])


class QpuRunRequest(BaseModel):
    """POST /chemflow/qpu/jobs —— 把一条分子轨迹的线路提交真机。

    ``groups`` 是测量组数（QWC 分组，每组一次真机 job）：1 = 只测对角组
    （最省，给计算基 counts + 对角能量；非对角项不计入，覆盖率如实返回）。
    """

    run_id: str = Field(description="要提交的分子轨迹 run_id")
    shots: int = Field(default=1024, ge=1, le=100000, description="每组真机采样次数")
    backend: str | None = Field(default=None, description="QPU 名；缺省自动选在线真机")
    groups: int = Field(default=1, ge=1, le=200, description="提交的 QWC 测量组数")
    circuit_source: str = Field(
        default="lean",
        description="上真机的线路：lean=高压缩抗噪线路（保真度≥0.99 且 ΔE≤1mHa，两比特门最少，默认）/ min=最小等价线路（保真度 1.0）/ ansatz=UCCSD 拟设本体",
    )


class RunMoleculeRequest(BaseModel):
    """POST /chemflow/molecules —— 按分子触发原生五-skill 流水线。"""

    molecule: str = Field(default="", description="分子名/中文名（任意常见分子）或 pyscf 坐标")
    smiles: str | None = Field(default=None, description="可选 SMILES（名字无法识别时使用）")
    charge: int | None = None
    basis: str = "sto-3g"
    n_orb: int | None = Field(default=None, description="活性空间轨道数（缺省按价电子自动选）")
    active_elec: int | None = Field(default=None, description="活性电子数（缺省按价电子自动选）")
    profile: str | None = Field(default=None, description="资源档位 low/balanced/max")
    force: bool = False


@router.get("/chemflow/skills")
async def list_chemflow_skills(state: AppState = Depends(get_state)) -> dict:
    skills = state.chemflow_skills
    if skills is None:
        return {"skills": [], "qpu_available": False}
    return {"skills": skills.skills(), "qpu_available": skills.has_qpu}


@router.get("/chemflow/trajectories")
async def list_chemflow_trajectories(
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> list[dict]:
    skills = state.chemflow_skills
    if skills is None:
        return []
    return skills.list_runs(tenant.tenant_id)


@router.get("/chemflow/trajectories/{run_id}")
async def get_chemflow_trajectory(
    run_id: str,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    skills = state.chemflow_skills
    if skills is None:
        raise NotFoundError("chemflow trajectory", run_id)
    return skills.get_run(tenant.tenant_id, run_id)


@router.get("/chemflow/molecules")
async def list_chemflow_molecules(
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> list[dict]:
    native = state.chemflow_native
    if native is None:
        return []
    return native.list_runs(tenant.tenant_id)


@router.get("/chemflow/molecules/{run_id}")
async def get_chemflow_molecule(
    run_id: str,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    native = state.chemflow_native
    if native is None:
        raise NotFoundError("chemflow molecule run", run_id)
    return native.get_run(tenant.tenant_id, run_id)


@router.post("/chemflow/molecules")
async def run_chemflow_molecule(
    body: RunMoleculeRequest,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """按分子触发一次原生五-skill 流水线（REST 便捷入口，语义与聊天工具一致）。

    与 chemflow 子 Agent 的 ``chemflow_run_molecule`` 共用同一套逻辑：
    任意分子（名字/中文/SMILES/坐标）解析、按租户缓存（已有则复用）、未命中才真跑。
    """
    if state.chemflow_native is None:
        raise NotFoundError("chemflow native runtime", "unavailable")
    if not body.molecule.strip() and not (body.smiles or "").strip():
        raise NotFoundError("molecule or smiles", "required")

    ctx = ToolContext(
        conversation_id="rest",
        tenant_id=tenant.tenant_id,
        agent_id=CHEMFLOW_AGENT_ID,
        message_id="rest",
        run_key="rest",
    )
    args = {
        "molecule": body.molecule,
        "smiles": body.smiles,
        "charge": body.charge,
        "basis": body.basis,
        "n_orb": body.n_orb,
        "active_elec": body.active_elec,
        "resource_profile": body.profile,
        "force": body.force,
    }
    import json as _json

    raw = await state.tools.execute(ctx, "chemflow_run_molecule", _json.dumps(args))
    return _json.loads(raw)


# ---------------------------------------------------------------------------
# 分子轨迹删除（清掉旧记录）
# ---------------------------------------------------------------------------


@router.delete("/chemflow/molecules/{run_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_chemflow_molecule(
    run_id: str,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> None:
    """删除单条分子轨迹（含产物目录）；跨租户按不存在处理（404）。"""
    native = state.chemflow_native
    if native is None:
        raise NotFoundError("chemflow molecule run", run_id)
    native.delete_run(tenant.tenant_id, run_id)


@router.delete("/chemflow/molecules")
async def clear_chemflow_molecules(
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """清空当前租户的全部分子轨迹，返回删除条数（其他租户不受影响）。"""
    native = state.chemflow_native
    if native is None:
        return {"deleted": 0}
    return {"deleted": native.clear_runs(tenant.tenant_id)}


# ---------------------------------------------------------------------------
# 真机运行模块（logicalcloud QPU）
# ---------------------------------------------------------------------------


@router.get("/chemflow/qpu/backends")
async def list_qpu_backends(
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """在线 QPU 后端（cloud-observed）；不可用时 ok=false 并给出原因。"""
    qpu = state.chemflow_qpu
    if qpu is None:
        return {"ok": False, "backends": [], "online": 0,
                "error": "chemflow QPU runtime unavailable"}
    from starlette.concurrency import run_in_threadpool

    return await run_in_threadpool(qpu.backends)


@router.get("/chemflow/qpu/plan/{run_id}")
async def get_qpu_plan(
    run_id: str,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """该分子的真机测量分组计划（组数/项数/每组系数规模），用于前端预估成本。"""
    qpu = state.chemflow_qpu
    native = state.chemflow_native
    if qpu is None or native is None:
        raise NotFoundError("chemflow QPU runtime", "unavailable")
    record = native.get_run(tenant.tenant_id, run_id)
    return await qpu.plan_summary(record)


@router.post("/chemflow/qpu/jobs")
async def submit_qpu_job(
    body: QpuRunRequest,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """把 ``body.run_id`` 的导出门电路真实提交真机，返回实测 counts 与能量。

    同步等待真机排队与执行（默认每组数秒到数十秒，A100 免费替代路径仍在
    VQE 标签页）。失败语义：无电路/无适配器 → 422；云端 402 余额不足 →
    402 且消息含报价与余额（前端原样展示）。
    """
    qpu = state.chemflow_qpu
    native = state.chemflow_native
    if qpu is None or native is None:
        raise NotFoundError("chemflow QPU runtime", "unavailable")
    record = native.get_run(tenant.tenant_id, body.run_id)
    return await qpu.submit(
        tenant.tenant_id,
        record,
        shots=body.shots,
        backend=body.backend,
        groups=body.groups,
        circuit_source=body.circuit_source,
    )


@router.get("/chemflow/qpu/jobs")
async def list_qpu_jobs(
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> list[dict]:
    """当前租户的真机运行历史（按时间倒序，不含完整 counts）。"""
    qpu = state.chemflow_qpu
    if qpu is None:
        return []
    return qpu.list_jobs(tenant.tenant_id)


@router.get("/chemflow/qpu/jobs/{job_id}")
async def get_qpu_job(
    job_id: str,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """单次真机运行的完整记录（含 counts）。"""
    qpu = state.chemflow_qpu
    if qpu is None:
        raise NotFoundError("QPU job", job_id)
    return qpu.get_job(tenant.tenant_id, job_id)


@router.delete("/chemflow/qpu/jobs/{job_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_qpu_job(
    job_id: str,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> None:
    """删除单条真机运行记录（不影响云端 job 本身）。"""
    qpu = state.chemflow_qpu
    if qpu is None:
        raise NotFoundError("QPU job", job_id)
    qpu.delete_job(tenant.tenant_id, job_id)
