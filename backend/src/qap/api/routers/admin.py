"""管理端点（契约 §5/§8 v1.1 + §5 v1.2 管理权限）：渠道池 CRUD +
插件安装生命周期管理。

全部需要租户鉴权（Bearer / ?api_key=，与会话端点一致）且
**role = admin**（v1.2 守卫 ``require_admin``：非 admin → 403
``{"error":{"code":"forbidden"}}``，守卫先于端点自身校验；前端隐藏
管理分区只是 UX，强制力在此）。

渠道池（§5 v1.1，密钥脱敏）：
- ``GET /api/v1/admin/models`` → ``{"models": ModelChannel[]}``
  （``has_api_key`` = 环境变量非空或本地文件内联；**绝不回传密钥明文**）；
- ``PUT /api/v1/admin/models/{ref}``：更新或创建渠道并持久化
  config.local.toml；``api_key_inline`` 只写本地文件，响应只体现
  has_api_key；provider/default_thinking 非法 → 422；
- ``DELETE /api/v1/admin/models/{ref}``：仅可删本地覆盖渠道（204）；
  基底渠道（config.toml）或仍被 agents/插件引用 → 409。

插件（§8 v1.1）：
- ``POST /api/v1/admin/plugins/install`` ``{"source_path"}``：本地目录 →
  复制到 ``agents.plugins_dir`` 并注册（201）；重名 409；清单缺失/入口
  无法导入 422 带原因；
- ``GET /api/v1/admin/plugins``：builtin + installed + enabled + broken 原因；
- ``PUT /api/v1/admin/plugins/{id}`` ``{"enabled": bool}``：启停并持久化
  config.local.toml ``[agents.plugin_state]``；
- ``DELETE /api/v1/admin/plugins/{id}``：卸载目录 + 清状态；builtin 409。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Response, status
from pydantic import BaseModel, ConfigDict, Field

from qap.api.deps import get_state, require_admin
from qap.api.state import AppState
from qap.core.config import ModelConfig
from qap.core.errors import ConflictError, NotFoundError
from qap.tenancy.service import TenantContext

router = APIRouter(prefix="/admin", tags=["admin"], dependencies=[Depends(require_admin)])


# ---------- 请求/响应模型 ----------

class ModelChannelInput(BaseModel):
    """PUT …/admin/models/{ref} 请求体（契约 §5 ModelChannelInput）。

    ``api_key_inline``：明文密钥——只写 config.local.toml（gitignored），
    响应与 GET 中只体现为 ``has_api_key: true``。
    """

    model_config = ConfigDict(extra="forbid")

    provider: str = Field(min_length=1)
    model: str = Field(min_length=1)
    base_url: str | None = None
    api_key_env: str | None = None
    api_key_inline: str | None = None
    timeout_seconds: float = Field(default=120.0, gt=0)
    default_thinking: str = "high"


class ModelChannelOut(BaseModel):
    """GET/PUT 响应体（密钥脱敏：无 api_key_inline 字段）。"""

    model_config = ConfigDict(extra="forbid")

    ref: str
    provider: str
    model: str
    base_url: str | None
    api_key_env: str | None
    has_api_key: bool
    default_thinking: str
    timeout_seconds: float


class InstallPluginRequest(BaseModel):
    """POST …/plugins/install 请求体。"""

    model_config = ConfigDict(extra="forbid")

    source_path: str = Field(min_length=1)


class PluginEnableRequest(BaseModel):
    """PUT …/plugins/{id} 请求体。"""

    model_config = ConfigDict(extra="forbid")

    enabled: bool


# ---------- 渠道池 ----------

def _channel_view(state: AppState, ref: str, entry: ModelConfig) -> ModelChannelOut:
    """ModelConfig → 脱敏视图（has_api_key = 内联或环境变量可用）。"""
    return ModelChannelOut(
        ref=ref,
        provider=entry.provider,
        model=entry.model,
        base_url=entry.base_url,
        api_key_env=entry.api_key_env,
        has_api_key=bool(state.config.resolve_api_key(ref)),
        default_thinking=entry.default_thinking,
        timeout_seconds=entry.timeout_seconds,
    )


def _referencing_agents(state: AppState, ref: str) -> list[str]:
    """仍引用该渠道的 agents（悬空引用防护：default_model_ref/builtin/插件）。"""
    referencers: list[str] = []
    if state.config.agents.default_model_ref == ref:
        referencers.append("agents.default_model_ref")
    for agent_id, entry in state.config.agents.builtin.items():
        if entry.model_ref == ref:
            referencers.append(f"agents.builtin.{agent_id}")
    for info in state.plugins.list():
        if info.model_ref == ref:
            referencers.append(f"plugin {info.id}")
    return referencers


@router.get("/models")
async def list_models(
    tenant: TenantContext = Depends(require_admin),
    state: AppState = Depends(get_state),
) -> dict:
    """渠道池全量（密钥脱敏；含基底与本地覆盖的合并视图）。"""
    models = [
        _channel_view(state, ref, entry).model_dump()
        for ref, entry in state.config.models.items()
    ]
    return {"models": models}


@router.put("/models/{ref}")
async def put_model(
    ref: str,
    payload: ModelChannelInput,
    tenant: TenantContext = Depends(require_admin),
    state: AppState = Depends(get_state),
) -> dict:
    """更新或创建渠道：校验（非法 provider/thinking → 422；v1.6 无 mock
    渠道）→ 写 config.local.toml → 运行时即时生效（providers 表原地替换）。"""
    try:
        entry = ModelConfig.model_validate(payload.model_dump())
        # 与启动加载一致的引用完整性：一切渠道（v1.6 无 mock）需
        # base_url + 密钥来源
        missing = [
            name
            for name, value in (
                ("base_url", entry.base_url),
                ("api_key_env or api_key_inline",
                 entry.api_key_env or entry.api_key_inline),
            )
            if not value
        ]
        if missing:
            raise ValueError(f"provider {entry.provider!r} requires {', '.join(missing)}")
    except Exception as exc:
        from qap.core.errors import ValidationFailed

        raise ValidationFailed(f"invalid model channel {ref!r}: {exc}") from exc
    if state.local_store is None:  # 组装缺位防御（无文件落点即无法持久化）
        raise ConflictError("no config.local.toml backing store configured")
    # 内联密钥只落本地文件（绝不回传、绝不出现在基底配置）
    state.local_store.upsert_model(ref, entry.model_dump())
    state.config.models[ref] = entry
    state.providers[ref] = _build_provider(entry)
    return _channel_view(state, ref, entry).model_dump()


@router.delete("/models/{ref}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_model(
    ref: str,
    tenant: TenantContext = Depends(require_admin),
    state: AppState = Depends(get_state),
) -> Response:
    """删除本地覆盖渠道；基底渠道或被引用渠道 → 409。"""
    if ref in state.base_model_refs:
        raise ConflictError(
            f"model channel {ref!r} is defined in the base config.toml and "
            "cannot be deleted (override or disable it instead)"
        )
    if ref not in state.config.models:
        raise NotFoundError("model channel", ref)
    referencers = _referencing_agents(state, ref)
    if referencers:
        raise ConflictError(
            f"model channel {ref!r} is still referenced by: "
            + ", ".join(referencers)
        )
    if state.local_store is not None:
        state.local_store.delete_model(ref)
    state.config.models.pop(ref, None)
    state.providers.pop(ref, None)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _build_provider(entry: ModelConfig):
    """为渠道构造 provider（工厂；本地导入避免循环依赖风险）。"""
    from qap.agents.providers.factory import create_provider

    return create_provider(entry)


# ---------- 插件 ----------

@router.post("/plugins/install", status_code=status.HTTP_201_CREATED)
async def install_plugin(
    payload: InstallPluginRequest,
    tenant: TenantContext = Depends(require_admin),
    state: AppState = Depends(get_state),
) -> dict:
    """安装插件（来源目录校验 → 复制 → 注册并刷新 orchestrator 专家清单）。"""
    return state.plugin_manager.install(payload.source_path)


@router.get("/plugins")
async def list_plugins(
    tenant: TenantContext = Depends(require_admin),
    state: AppState = Depends(get_state),
) -> dict:
    """全部插件的管理视图（含 broken 原因；密钥无关，无脱敏需求）。"""
    return {"plugins": state.plugin_manager.list_plugins()}


@router.put("/plugins/{plugin_id}")
async def set_plugin_enabled(
    plugin_id: str,
    payload: PluginEnableRequest,
    tenant: TenantContext = Depends(require_admin),
    state: AppState = Depends(get_state),
) -> dict:
    """启停插件；状态持久化到 config.local.toml（builtin 亦可启停）。"""
    return state.plugin_manager.set_enabled(plugin_id, payload.enabled)


@router.delete("/plugins/{plugin_id}", status_code=status.HTTP_204_NO_CONTENT)
async def uninstall_plugin(
    plugin_id: str,
    tenant: TenantContext = Depends(require_admin),
    state: AppState = Depends(get_state),
) -> Response:
    """卸载已安装插件（删目录 + 清持久化状态）；builtin → 409。"""
    state.plugin_manager.uninstall(plugin_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------- 硬件计算节点（v1.10：admin 增删 GPU/CPU 节点） ----------

class HardwareNodeAdminInput(BaseModel):
    """PUT …/admin/hardware/nodes/{id} 请求体：计算节点（仅 gpu/cpu）。

    QPU 由 logicalcloud provider 云端实拉，不接受手工增删；``ssh_key`` 仅是
    secrets/ssh 下的密钥**文件名**（永不回传私钥内容）。
    """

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


def _node_admin_view(state: AppState, node, *, is_base: bool, ssh_key: str | None) -> dict:
    """节点配置视图（含 host/ssh_key 管理细节；供管理端，非普通租户端点）。"""
    cfg = node.model_dump()
    return {
        "id": node.id,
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
        "metrics": cfg.get("metrics"),
        "is_base": is_base,
    }


def _base_ssh_keys(state: AppState) -> dict[str, str | None]:
    """基底 config 节点的 id → ssh_key 映射（编辑时回填）。"""
    out: dict[str, str | None] = {}
    for n in state.config.hardware.nodes:
        if n.id in state.base_node_ids:
            out[n.id] = getattr(n, "ssh_key", None)
    return out


@router.get("/hardware/nodes")
async def list_hardware_nodes(
    tenant: TenantContext = Depends(require_admin),
    state: AppState = Depends(get_state),
) -> dict:
    """全部节点（含 host/ssh_key 管理字段）：基底 + 自定义。"""
    base_keys = _base_ssh_keys(state)
    custom = {str(n.get("id")): n.get("ssh_key") for n in (
        state.custom_node_store.load() if state.custom_node_store else []
    )}
    nodes = []
    for node in state.nodes.snapshot():
        if node.owner is not None:
            continue  # 租户私有节点不归全局管理
        is_base = node.id in state.base_node_ids
        ssh_key = custom.get(node.id) or (base_keys.get(node.id) if is_base else None)
        nodes.append(_node_admin_view(state, node, is_base=is_base, ssh_key=ssh_key))
    return {"nodes": nodes}


@router.put("/hardware/nodes/{node_id}")
async def put_hardware_node(
    node_id: str,
    payload: HardwareNodeAdminInput,
    tenant: TenantContext = Depends(require_admin),
    state: AppState = Depends(get_state),
) -> dict:
    """新增/编辑一个 GPU/CPU 计算节点：校验 → 注册表即时生效 → 持久化。"""
    import random as _random

    from qap.core.errors import ValidationFailed
    from qap.core.config import HardwareNodeConfig
    from qap.domain.models import HardwareNode
    from qap.hardware.metrics import build_initial_metrics
    from qap.hardware.registry import derive_host

    try:
        cfg = HardwareNodeConfig(
            id=node_id,
            kind=payload.kind,  # type: ignore[arg-type]
            name=payload.name,
            model=payload.model,
            capacity=payload.capacity,
            status=payload.status,  # type: ignore[arg-type]
            host=payload.host,
            ssh_key=payload.ssh_key,
            exec_url=payload.exec_url,
            vram_total_gb=payload.vram_total_gb,
            cpu_cores=payload.cpu_cores,
            memory_total_gb=payload.memory_total_gb,
        )
    except Exception as exc:
        raise ValidationFailed(f"invalid hardware node {node_id!r}: {exc}") from exc
    node = HardwareNode(
        id=cfg.id,
        kind=cfg.kind,
        name=cfg.name,
        model=cfg.model,
        capacity=cfg.capacity,
        status=cfg.status,
        host=cfg.host or derive_host(cfg.kind, cfg.name, cfg.model),
        metrics=build_initial_metrics(cfg, _random.Random()),
    )
    state.nodes.upsert(node, simulated=True, exec_url=cfg.exec_url)
    if state.custom_node_store is not None:
        state.custom_node_store.upsert(
            {k: v for k, v in cfg.model_dump().items() if v is not None}
        )
    state.events.publish(
        "hardware.updated", {"nodes": [n.model_dump() for n in state.nodes.snapshot()]}
    )
    return _node_admin_view(
        state, state.nodes.get(node_id), is_base=node_id in state.base_node_ids,
        ssh_key=cfg.ssh_key,
    )


@router.delete("/hardware/nodes/{node_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_hardware_node(
    node_id: str,
    tenant: TenantContext = Depends(require_admin),
    state: AppState = Depends(get_state),
) -> Response:
    """删除一个自定义计算节点；基底节点 → 409（编辑覆盖而非删除）。"""
    if node_id in state.base_node_ids:
        raise ConflictError(
            f"hardware node {node_id!r} is defined in the base config.toml and "
            "cannot be deleted (override it via PUT instead)"
        )
    existing_node = state.nodes.find(node_id)
    if existing_node is None:
        raise NotFoundError("hardware node", node_id)
    if existing_node.owner is not None:
        raise ConflictError(
            f"hardware node {node_id!r} belongs to a tenant and is not managed here"
        )
    if state.custom_node_store is not None:
        state.custom_node_store.delete(node_id)
    state.nodes.remove(node_id)
    state.events.publish(
        "hardware.updated", {"nodes": [n.model_dump() for n in state.nodes.snapshot()]}
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
