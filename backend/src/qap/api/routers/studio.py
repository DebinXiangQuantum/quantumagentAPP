"""画板 CPU 执行接口。与 Agent 调用和真机计费入口分离。"""
from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, field_validator

from qap.agents.studio_jobs import StudioJobs
from qap.api.deps import get_state, require_tenant
from qap.api.state import AppState
from qap.core.errors import QapError
from qap.tenancy.service import TenantContext

router = APIRouter(prefix="/chemflow/studio/runs", tags=["chemflow"])


class StudioRequest(BaseModel):
    """只让客户端提供原始源码，不接受命令、解释器、资源上限或文件路径。"""
    model_config = ConfigDict(extra="forbid")
    code: str = Field(min_length=1, max_length=204800)

    @field_validator("code")
    @classmethod
    def valid_source(cls, value: str) -> str:
        """与 Agent 入板上限一致，以 UTF-8 字节计量；不改写空格与换行。"""
        if not value.strip() or "\x00" in value or len(value.encode("utf-8")) > 204800:
            raise ValueError("请输入不超过 200 KiB 的非空代码。")
        return value


def _jobs(state: AppState) -> StudioJobs:
    """后端未接入隔离运行时应明确提示，前端仍可静态看结构。"""
    jobs = state.studio_runs
    if jobs is None:
        raise QapError("studio_unavailable", "当前服务器未配置隔离的 QCL 运行环境，仍可编辑和预览分子。")
    return jobs


@router.post("", status_code=202)
async def submit_run(
    body: StudioRequest, tenant: TenantContext = Depends(require_tenant), state: AppState = Depends(get_state)
) -> dict:
    """提交当前编辑器快照。"""
    return await _jobs(state).submit(tenant.tenant_id, body.code)


@router.get("/{run_id}")
async def get_run(
    run_id: str, tenant: TenantContext = Depends(require_tenant), state: AppState = Depends(get_state)
) -> dict:
    """查询本租户运行状态和最终输出。"""
    return _jobs(state).read(tenant.tenant_id, run_id)


@router.post("/{run_id}/cancel")
async def cancel_run(
    run_id: str, tenant: TenantContext = Depends(require_tenant), state: AppState = Depends(get_state)
) -> dict:
    """幂等取消本租户的任务。"""
    return await _jobs(state).cancel(tenant.tenant_id, run_id)
