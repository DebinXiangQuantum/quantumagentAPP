"""硬件端点：拓扑快照（按租户过滤）+ 租户私有节点 CRUD（v1.12）。

- ``GET /api/v1/hardware``：返回**全局节点 + 本租户私有节点**（其它租户的
  私有节点不返回，避免泄露）。
- ``GET/PUT/DELETE /api/v1/me/hardware/nodes[/{ref}]``：普通用户登记/管理
  **自己的** GPU/CPU 节点（自带 SSH 密钥文件名 + 执行端点）。私有节点只
  对其所有者可调度（分配器按 owner 过滤），官方管理员看不到也改不了。
"""

from __future__ import annotations

import random as _random

from fastapi import APIRouter, Depends, Response, status
from pydantic import BaseModel, ConfigDict, Field

from qap.api.deps import get_state, require_admin, require_tenant
from qap.api.state import AppState, tenant_node_id
from qap.core.config import HardwareNodeConfig
from qap.core.errors import NotFoundError, ValidationFailed
from qap.domain.models import HardwareNode
from qap.hardware.metrics import build_initial_metrics
from qap.hardware.registry import derive_host
from qap.tenancy.service import TenantContext

router = APIRouter(tags=["hardware"], dependencies=[Depends(require_tenant)])


@router.get("/hardware")
async def list_hardware(
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """全局节点 + 本租户私有节点（利用率、容量与活动分配）。"""
    nodes = [
        n.model_dump()
        for n in state.nodes.snapshot()
        if n.owner is None or n.owner == tenant.tenant_id
    ]
    return {"nodes": nodes}


# ---------- 租户私有节点（普通用户自带服务器） ----------

class MyNodeInput(BaseModel):
    """PUT /me/hardware/nodes/{ref} 请求体：GPU/CPU 计算节点。"""

    model_config = ConfigDict(extra="forbid")

    kind: str = Field(pattern=r"^(gpu|cpu)$")
    name: str = Field(min_length=1, max_length=120)
    model: str = Field(min_length=1, max_length=120)
    capacity: int = Field(ge=1, le=64)
    status: str = Field(default="online", pattern=r"^(online|offline)$")
    host: str | None = Field(default=None, max_length=120)
    ssh_key: str | None = Field(default=None, max_length=120)
    exec_url: str | None = Field(default=None, max_length=300)
    vram_total_gb: float | None = Field(default=None, gt=0)
    cpu_cores: int | None = Field(default=None, ge=1)
    memory_total_gb: float | None = Field(default=None, gt=0)


def _my_node_view(state: AppState, node: HardwareNode, ref: str, ssh_key: str | None) -> dict:
    """租户私有节点管理视图（不含私钥本体；ssh_key 仅文件名）。"""
    return {
        "ref": ref,
        "node_ref": node.id,
        "kind": node.kind,
        "name": node.name,
        "model": node.model,
        "capacity": node.capacity,
        "status": node.status,
        "host": node.host,
        "ssh_key": ssh_key,
        "has_ssh_key": bool(ssh_key),
        "exec_url": state.nodes.exec_endpoint(node.id),
        "utilization": node.utilization,
        "allocations": [a.model_dump() for a in node.allocations],
        "metrics": node.model_dump().get("metrics"),
    }


def _strip_node_ref(tenant_id: str, node_id: str) -> str | None:
    """registry 命名空间 id → 显示 ref；非本租户前缀返回 None。"""
    prefix = f"user:{tenant_id}:"
    return node_id[len(prefix):] if node_id.startswith(prefix) else None


@router.get("/me/hardware/nodes", dependencies=[Depends(require_admin)])
async def list_my_nodes(
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """本租户私有节点列表。"""
    stored = state.tenant_node_store.tenant(tenant.tenant_id) if state.tenant_node_store else {}
    out = []
    for node in state.nodes.snapshot():
        if node.owner != tenant.tenant_id:
            continue
        ref = _strip_node_ref(tenant.tenant_id, node.id)
        if ref is None:
            continue
        ssh_key = (stored.get(ref) or {}).get("ssh_key")
        out.append(_my_node_view(state, node, ref, ssh_key))
    return {"nodes": out}


@router.put("/me/hardware/nodes/{ref}", dependencies=[Depends(require_admin)])
async def put_my_node(
    ref: str,
    payload: MyNodeInput,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """新增/编辑本租户私有节点：校验 → 注册表即时生效（owner=租户）→ 持久化。"""
    ref = ref.strip()
    if not ref:
        raise ValidationFailed("node ref is required")
    if state.tenant_node_store is None:
        raise ValidationFailed("no tenant node store configured")
    node_id = tenant_node_id(tenant.tenant_id, ref)
    try:
        cfg = HardwareNodeConfig(
            id=node_id, kind=payload.kind,  # type: ignore[arg-type]
            name=payload.name, model=payload.model, capacity=payload.capacity,
            status=payload.status,  # type: ignore[arg-type]
            host=payload.host, ssh_key=payload.ssh_key, exec_url=payload.exec_url,
            vram_total_gb=payload.vram_total_gb, cpu_cores=payload.cpu_cores,
            memory_total_gb=payload.memory_total_gb,
        )
    except Exception as exc:
        raise ValidationFailed(f"invalid hardware node {ref!r}: {exc}") from exc
    node = HardwareNode(
        id=cfg.id, kind=cfg.kind, name=cfg.name, model=cfg.model,
        capacity=cfg.capacity, status=cfg.status,
        host=cfg.host or derive_host(cfg.kind, cfg.name, cfg.model),
        owner=tenant.tenant_id, metrics=build_initial_metrics(cfg, _random.Random()),
    )
    state.nodes.upsert(node, simulated=True, exec_url=cfg.exec_url)
    state.tenant_node_store.upsert(
        tenant.tenant_id, ref, {k: v for k, v in cfg.model_dump().items() if v is not None and k != "id"}
    )
    state.events.publish(
        "hardware.updated", {"nodes": [n.model_dump() for n in state.nodes.snapshot()]}
    )
    return _my_node_view(state, state.nodes.get(node_id), ref, cfg.ssh_key)


@router.delete("/me/hardware/nodes/{ref}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_admin)])
async def delete_my_node(
    ref: str,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> Response:
    """删除本租户的一个私有节点（不存在 → 404）。"""
    node_id = tenant_node_id(tenant.tenant_id, ref)
    if state.nodes.find(node_id) is None:
        raise NotFoundError("hardware node", ref)
    state.nodes.remove(node_id)
    if state.tenant_node_store is not None:
        state.tenant_node_store.delete(tenant.tenant_id, ref)
    state.events.publish(
        "hardware.updated", {"nodes": [n.model_dump() for n in state.nodes.snapshot()]}
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
