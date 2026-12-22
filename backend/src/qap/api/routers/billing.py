"""积分（点数）计费路由（模仿中转站按量计费）。

端点：
- ``GET /api/v1/me/credits``：当前租户余额 + 定价表 + 最近账本（任意租户）；
- ``GET /api/v1/admin/credits``：全部租户余额总览（admin）；
- ``POST /api/v1/admin/credits/{tenant_id}/topup``：给指定租户充值（admin）；
- ``PUT /api/v1/admin/credits/multiplier``：随时调整全局积分使用倍率（admin，
  写 config.local.toml 并立即生效）；
- ``PUT /api/v1/admin/credits/model-multiplier``：按 model_ref 调整单个 AI 的
  对话倍率（admin，与全局倍率叠加，立即生效）。

计费口径见 :mod:`qap.billing.service`；单价来自 ``config.toml [billing]``。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field

from qap.api.deps import get_state, require_admin, require_tenant
from qap.api.state import AppState
from qap.core.config import MAX_BILLING_MULTIPLIER
from qap.core.errors import ConflictError, NotFoundError, ValidationFailed
from qap.tenancy.service import TenantContext

router = APIRouter(tags=["billing"])


class TopupRequest(BaseModel):
    """POST …/admin/credits/{tenant_id}/topup 请求体。"""

    model_config = ConfigDict(extra="forbid")

    amount: float = Field(gt=0)
    note: str | None = None


class MultiplierRequest(BaseModel):
    """PUT …/admin/credits/multiplier 请求体。

    ``multiplier=0`` 表示暂停积分消耗；上限防止误操作。NaN/inf 由
    pydantic 拒绝（422），不会进入运行时。
    """

    model_config = ConfigDict(extra="forbid")

    multiplier: float = Field(
        ge=0, le=MAX_BILLING_MULTIPLIER, allow_inf_nan=False,
    )


class ModelMultiplierRequest(BaseModel):
    """PUT …/admin/credits/model-multiplier 请求体（单个 AI 模型）。"""

    model_config = ConfigDict(extra="forbid")

    ref: str = Field(min_length=1)
    multiplier: float = Field(
        ge=0, le=MAX_BILLING_MULTIPLIER, allow_inf_nan=False,
    )


@router.get("/me/credits")
async def my_credits(
    limit: int = Query(default=50, ge=1, le=200),
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """当前租户的积分余额、定价表与最近账本。"""
    tid = tenant.tenant_id
    return {
        "tenant_id": tid,
        "balance": state.billing.balance(tid),
        "enabled": state.billing.enabled,
        "pricing": state.billing.pricing(),
        "ledger": state.billing.ledger(tid, limit=limit),
    }


@router.get("/admin/credits")
async def admin_credits(
    tenant: TenantContext = Depends(require_admin),
    state: AppState = Depends(get_state),
) -> dict:
    """全部租户余额总览（admin）：余额 + 名称/角色。"""
    balances = state.billing.all_balances()
    rows = []
    for tid in state.tenants.all_tenant_ids():
        ctx = state.tenants.tenant_by_id(tid)
        rows.append(
            {
                "tenant_id": tid,
                "name": ctx.tenant.name,
                "role": ctx.tenant.role,
                "enabled": ctx.tenant.enabled,
                # balance() 懒开户：未触达的租户也补上初始积分。
                "balance": balances.get(tid, state.billing.balance(tid)),
            }
        )
    return {"pricing": state.billing.pricing(), "tenants": rows}


@router.put("/admin/credits/multiplier")
async def admin_set_multiplier(
    payload: MultiplierRequest,
    tenant: TenantContext = Depends(require_admin),
    state: AppState = Depends(get_state),
) -> dict:
    """随时调整全局积分使用倍率（admin）：先落盘 config.local.toml，再即时生效。"""
    if state.local_store is None:
        raise ConflictError("no config.local.toml backing store configured")
    state.local_store.set_billing_multiplier(payload.multiplier)
    state.billing.set_multiplier(payload.multiplier)
    return {"pricing": state.billing.pricing()}


@router.put("/admin/credits/model-multiplier")
async def admin_set_model_multiplier(
    payload: ModelMultiplierRequest,
    tenant: TenantContext = Depends(require_admin),
    state: AppState = Depends(get_state),
) -> dict:
    """按模型设置对话倍率（admin）：落盘 config.local.toml 并即时生效。"""
    ref = payload.ref.strip()
    if not ref:
        raise ValidationFailed("ref must be non-empty")
    if state.local_store is None:
        raise ConflictError("no config.local.toml backing store configured")
    try:
        state.local_store.set_billing_model_multiplier(ref, payload.multiplier)
        multiplier = state.billing.set_model_multiplier(ref, payload.multiplier)
    except ValueError as exc:
        raise ValidationFailed(str(exc)) from exc
    return {"ref": ref, "multiplier": multiplier, "pricing": state.billing.pricing()}


@router.post("/admin/credits/{tenant_id}/topup")
async def admin_topup(
    tenant_id: str,
    payload: TopupRequest,
    tenant: TenantContext = Depends(require_admin),
    state: AppState = Depends(get_state),
) -> dict:
    """给指定租户充值积分（admin）；未知租户 → 404。"""
    try:
        state.tenants.tenant_by_id(tenant_id)
    except NotFoundError:
        raise NotFoundError("tenant", tenant_id) from None
    res = state.billing.topup(tenant_id, payload.amount, by=tenant.tenant_id)
    return {
        "tenant_id": tenant_id,
        "balance": res["balance"],
        "entry": res["entry"],
    }
