"""GET /api/v1/tasks —— 任务查询（契约 §5）。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, ConfigDict, Field

from qap.api.deps import get_state, require_tenant
from qap.api.state import AppState
from qap.compute.gpu_auth import GpuCredential
from qap.core.errors import ConflictError
from qap.tenancy.service import TenantContext

router = APIRouter(tags=["tasks"], dependencies=[Depends(require_tenant)])

_TERMINAL_STATUSES = frozenset({"succeeded", "failed", "cancelled"})


class GpuCredentialRequest(BaseModel):
    """GPU 凭据只存在于请求体与任务内存，不写入会话或任务序列化数据。"""

    model_config = ConfigDict(extra="forbid")

    step_id: str = Field(min_length=1, max_length=64)
    username: str = Field(min_length=1, max_length=128)
    credential: str = Field(min_length=1, max_length=65_536)


@router.get("/tasks")
async def list_tasks(
    conversation_id: str | None = Query(default=None),
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> list[dict]:
    """当前租户的任务列表（最新在前；可按 conversation_id 过滤）。

    注意：任务对象由调度器就地更新，返回的是查询时刻的快照。
    """
    tasks = state.tasks.list_for_tenant(tenant.tenant_id, conversation_id)
    return [task.model_dump() for task in tasks]


@router.get("/tasks/{task_id}")
async def get_task(
    task_id: str,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """单个任务详情；他租任务与不存在同语义 404。"""
    task = state.tasks.get(task_id, tenant.tenant_id)
    return task.model_dump()


@router.post("/tasks/{task_id}/cancel")
async def cancel_task(
    task_id: str,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """停止运行中/等待中的任务；已结束任务幂等返回。"""
    active = await state.scheduler.cancel_task(task_id, tenant.tenant_id)
    if active is not None:
        return active.model_dump()
    # 进程重启后 Store 中可能残留 running/pending 任务；没有活动进程时直接
    # 标记为 cancelled，让用户能清理这些历史状态。
    task = state.tasks.get(task_id, tenant.tenant_id)
    if task.status in _TERMINAL_STATUSES:
        return task.model_dump()
    for step in task.steps:
        if step.status in ("pending", "running"):
            step.status = "cancelled"
            step.error = "cancelled by user"
            step.finished_at = step.finished_at or task.created_at
    task.status = "cancelled"
    update = getattr(state.tasks, "update", None)
    if callable(update):
        update(task)
    return task.model_dump()


@router.delete("/tasks/{task_id}", status_code=204)
async def delete_task(
    task_id: str,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> Response:
    """删除当前用户的一条已结束任务；运行中任务拒绝删除。"""
    task = state.tasks.get(task_id, tenant.tenant_id)
    if task.status not in _TERMINAL_STATUSES:
        raise ConflictError(
            f"task {task_id!r} is still {task.status}; only finished tasks can be deleted"
        )
    state.tasks.delete(task_id, tenant.tenant_id)
    return Response(status_code=204)


@router.post("/tasks/{task_id}/gpu-credential")
async def provide_gpu_credential(
    task_id: str,
    payload: GpuCredentialRequest,
    response: Response,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """为等待中的 GPU 步临时提供密码/访问密钥，并恢复调度。

    凭据不落库、不回显；任务终态时由调度器清除。跨租户与不存在同为 404。
    """
    # 必须命中调度器持有的运行实例：SQLite 反序列化副本没有私有等待表。
    task = state.scheduler.active_task(task_id, tenant.tenant_id)
    if task is None:
        raise ConflictError("GPU credential is not requested for this task")
    username = payload.username.strip()
    credential = payload.credential.strip()
    if not username or not credential:
        raise ConflictError("GPU username and credential must not be blank")
    node_id = task._gpu_credential_waiting.get(payload.step_id)
    if node_id is None:
        pending = next(
            (item for item in task.gpu_credential_pending if item.step_id == payload.step_id),
            None,
        )
        node_id = pending.node_id if pending is not None else None
    if node_id is None:
        raise ConflictError("GPU credential is not requested for this step")
    # 同一登录会话内复用：只保存在服务端进程内存，不写数据库/配置。
    state.gpu_credentials[(tenant.tenant_id, node_id)] = GpuCredential(
        username=username,
        password=credential,
    )
    state.scheduler.provide_gpu_credential(
        task, payload.step_id, username, credential
    )
    response.headers["Cache-Control"] = "no-store"
    return {"task_id": task.id, "step_id": payload.step_id, "accepted": True}


@router.delete("/tasks")
async def clear_task_history(
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """清空当前用户的已结束任务历史；运行中任务保留。"""
    deleted_ids: list[str] = []
    skipped_active = 0
    for task in state.tasks.list_for_tenant(tenant.tenant_id):
        if task.status in _TERMINAL_STATUSES:
            state.tasks.delete(task.id, tenant.tenant_id)
            deleted_ids.append(task.id)
        else:
            skipped_active += 1
    return {
        "deleted": len(deleted_ids),
        "deleted_ids": deleted_ids,
        "skipped_active": skipped_active,
    }
