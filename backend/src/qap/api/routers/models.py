"""模型渠道端点：选择器列表（任意租户）+ 租户私有渠道 CRUD（v1.11）。

- ``GET /api/v1/models``：输入区模型下拉数据源（任意已鉴权租户可读）。
  v1.11 起包含**全局渠道** + **本租户私有渠道**（命名空间 ref
  ``user:<tenant>:<ref>``），仅暴露选择所需字段（不含 base_url/key）。
- ``GET/PUT/DELETE /api/v1/me/models[/{ref}]``：**普通用户**管理自己的私有
  渠道（自带 API Key）。严格按租户隔离——只能增删改自己名下的渠道，看不到
  也改不了别人的；官方（全局）渠道不在本端点范围内（只读、不可改）。

全局渠道池的管理（完整字段）仍走 ``/admin/models`` 且仅 admin（§5 v1.2）。
"""

from __future__ import annotations

import os

from fastapi import APIRouter, Depends, Response, status
from pydantic import BaseModel, ConfigDict, Field

from qap.api.deps import get_state, require_tenant
from qap.api.state import AppState, tenant_ref
from qap.agents.providers.factory import create_provider
from qap.core.config import ModelConfig
from qap.core.errors import NotFoundError, ValidationFailed
from qap.tenancy.service import TenantContext

router = APIRouter(tags=["models"], dependencies=[Depends(require_tenant)])


class ModelSummary(BaseModel):
    """选择器条目：ref/provider/model/default_thinking/has_api_key（脱敏）。"""

    ref: str
    #: 展示名（租户私有渠道用去命名空间的短名；全局渠道缺省 None → 前端用 ref）
    label: str | None = None
    provider: str
    model: str
    default_thinking: str
    has_api_key: bool


def _cfg_has_key(entry: ModelConfig) -> bool:
    """渠道是否有可用密钥（内联优先，其次 api_key_env 环境变量）。"""
    if entry.api_key_inline:
        return True
    if entry.api_key_env:
        return bool(os.environ.get(entry.api_key_env))
    return False


def _global_summary(state: AppState, ref: str, entry: ModelConfig) -> ModelSummary:
    """全局渠道选择器视图。"""
    return ModelSummary(
        ref=ref,
        provider=entry.provider,
        model=entry.model,
        default_thinking=entry.default_thinking,
        has_api_key=bool(state.config.resolve_api_key(ref)),
    )


def _tenant_summary(tenant_id: str, ref: str, entry: ModelConfig) -> ModelSummary:
    """租户私有渠道选择器视图（ref 用命名空间，供消息 model_ref 直接解析）。"""
    return ModelSummary(
        ref=tenant_ref(tenant_id, ref),
        label=ref,
        provider=entry.provider,
        model=entry.model,
        default_thinking=entry.default_thinking,
        has_api_key=_cfg_has_key(entry),
    )


@router.get("/models")
async def list_selector_models(
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """全局渠道 + 本租户私有渠道的选择器视图（按配置序，全局在前）。"""
    summaries = [
        _global_summary(state, ref, entry).model_dump()
        for ref, entry in state.config.models.items()
    ]
    for ref, entry in state.tenant_models.get(tenant.tenant_id, {}).items():
        summaries.append(_tenant_summary(tenant.tenant_id, ref, entry).model_dump())
    return {"models": summaries}


# ---------- 租户私有渠道（普通用户自建 API Key） ----------

class MyChannelInput(BaseModel):
    """PUT /me/models/{ref} 请求体（与全局渠道同形状；ref 走路径）。"""

    model_config = ConfigDict(extra="forbid")

    provider: str = Field(pattern=r"^(openai|anthropic)$")
    model: str = Field(min_length=1, max_length=120)
    base_url: str = Field(min_length=1, max_length=300)
    api_key_env: str | None = Field(default=None, max_length=120)
    api_key_inline: str | None = Field(default=None, max_length=4096)
    default_thinking: str = Field(default="high", pattern=r"^(off|low|high|max)$")
    timeout_seconds: float = Field(default=120.0, gt=0)


def _my_channel_view(tenant_id: str, ref: str, entry: ModelConfig) -> dict:
    """租户私有渠道管理视图（不含密钥本体）。"""
    return {
        "ref": ref,
        "model_ref": tenant_ref(tenant_id, ref),
        "provider": entry.provider,
        "model": entry.model,
        "base_url": entry.base_url,
        "api_key_env": entry.api_key_env,
        "has_api_key": _cfg_has_key(entry),
        "default_thinking": entry.default_thinking,
        "timeout_seconds": entry.timeout_seconds,
    }


@router.get("/me/models")
async def list_my_models(
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """本租户私有渠道列表（不返回密钥本体）。"""
    return {
        "models": [
            _my_channel_view(tenant.tenant_id, ref, entry)
            for ref, entry in state.tenant_models.get(tenant.tenant_id, {}).items()
        ]
    }


@router.put("/me/models/{ref}")
async def put_my_model(
    ref: str,
    payload: MyChannelInput,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """新增/编辑本租户私有渠道；密钥只落租户私有存储，绝不回显。"""
    ref = ref.strip()
    if not ref:
        raise ValidationFailed("channel ref is required")
    try:
        entry = ModelConfig(
            provider=payload.provider,  # type: ignore[arg-type]
            model=payload.model,
            base_url=payload.base_url,
            api_key_env=payload.api_key_env,
            api_key_inline=payload.api_key_inline,
            default_thinking=payload.default_thinking,  # type: ignore[arg-type]
            timeout_seconds=payload.timeout_seconds,
        )
        if not (entry.api_key_env or entry.api_key_inline):
            raise ValueError("api_key_env or api_key_inline is required")
    except Exception as exc:
        raise ValidationFailed(f"invalid model channel {ref!r}: {exc}") from exc
    if state.tenant_model_store is None:
        raise ValidationFailed("no tenant channel store configured")
    # 若无内联密钥但已有旧内联密钥，保留（留空=不修改语义）
    existing = state.tenant_models.get(tenant.tenant_id, {}).get(ref)
    if existing is not None and not entry.api_key_inline and existing.api_key_inline:
        entry = entry.model_copy(update={"api_key_inline": existing.api_key_inline})
    state.providers[tenant_ref(tenant.tenant_id, ref)] = create_provider(entry)
    state.tenant_models.setdefault(tenant.tenant_id, {})[ref] = entry
    state.tenant_model_store.upsert(
        tenant.tenant_id,
        ref,
        {k: v for k, v in entry.model_dump().items() if v is not None},
    )
    return _my_channel_view(tenant.tenant_id, ref, entry)


@router.delete("/me/models/{ref}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_my_model(
    ref: str,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> Response:
    """删除本租户的一个私有渠道（不存在 → 404）。"""
    bucket = state.tenant_models.get(tenant.tenant_id, {})
    if ref not in bucket:
        raise NotFoundError("model channel", ref)
    bucket.pop(ref, None)
    state.providers.pop(tenant_ref(tenant.tenant_id, ref), None)
    if state.tenant_model_store is not None:
        state.tenant_model_store.delete(tenant.tenant_id, ref)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
