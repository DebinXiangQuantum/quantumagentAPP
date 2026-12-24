"""组装根：AppConfig → 全部运行时服务的单例容器（依赖注入的交汇点）。

设计约束：所有服务在**应用启动时**构造一次（fail-fast 于 lifespan），
路由层经 ``request.app.state.qap`` 取用；测试可绕过 FastAPI 直接
``build_app_state(config)`` 组装（见 tests/test_runtime.py 的 Rig）。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from qap.agents.plugin_manager import PluginManager
from qap.agents.qcl_runtime import QclRunner
from qap.agents.studio_jobs import StudioJobs
from qap.agents.plugins import PluginRegistry
from qap.agents.chemflow_runtime import ChemFlowRuntime
from qap.agents.confirmations import ConfirmationRegistry
from qap.agents.chemflow_skills import ChemFlowSkills
from qap.agents.chemflow_native import ChemFlowNative
from qap.agents.chemflow_qpu import ChemFlowQpu
from qap.agents.providers.base import LLMProvider
from qap.agents.providers.factory import create_provider
from qap.agents.runtime import AgentRuntime
from qap.agents.tools import PlatformTools
from qap.auth.service import AuthService
from qap.billing.service import Billing
from qap.billing.breakdown import build_breakdown
from qap.billing.store import PointsStore
from qap.auth.store import MemoryAuthStore, SqliteAuthStore
from qap.auth.verification import EmailVerificationService
from qap.core.config import AppConfig, LoadedConfig
from qap.core.errors import NotFoundError, SchedulingError
from qap.core.ids import IdGenerator
from qap.core.local_store import LOCAL_CONFIG_FILENAME, LocalConfigStore
from qap.core.paths import resolve_data_dir, resolve_under_data_root
from qap.compute.gpu_auth import GpuCredential
from qap.domain.attachments import (
    TEXT_INJECTION_CHAR_LIMIT,
    AttachmentStore,
)
from qap.domain.models import Artifact
from qap.domain.store import ConversationStore, MessageStore, TaskStore
from qap.events.bus import EventBus
from qap.hardware.allocator import Allocator
from qap.hardware.registry import NodeRegistry, build_node_registry, make_cloud_adapter
from qap.hardware.simulator import UtilizationSimulator
from qap.orchestrator.cloud_runner import CloudStepRunner
from qap.orchestrator.code_runner import CodeDispatchRunner
from qap.orchestrator.scheduler import Scheduler
from qap.tenancy.service import TenantService


def tenant_ref(tenant_id: str, ref: str) -> str:
    """租户私有渠道的全局唯一引用（providers 表键）：``user:<tenant>:<ref>``。"""
    return f"user:{tenant_id}:{ref}"


def tenant_node_id(tenant_id: str, ref: str) -> str:
    """租户私有节点的注册表 id（避免多租户同 id 冲突）：``user:<tenant>:<ref>``。"""
    return f"user:{tenant_id}:{ref}"


@dataclass
class AppState:
    """平台全部有状态服务的容器（单进程内存态）。"""

    config: AppConfig
    idgen: IdGenerator
    events: EventBus
    conversations: ConversationStore
    messages: MessageStore
    tasks: TaskStore
    #: 附件表（v1.3：内存字节存储；上传/raw/发消息引用三处共用）
    attachments: AttachmentStore
    tenants: TenantService
    #: 用户注册/登录/会话（注册用户映射到独立租户）
    auth: AuthService
    plugins: PluginRegistry
    nodes: NodeRegistry
    allocator: Allocator
    scheduler: Scheduler
    simulator: UtilizationSimulator
    runtime: AgentRuntime
    #: 平台工具实例（v1.4 显式暴露：云步产物发射锚点测试与管理扩展用）
    tools: PlatformTools
    #: 插件安装生命周期管理（admin 端点，v1.1 §8）
    plugin_manager: PluginManager
    #: (tenant_id, node_id) → 登录期 GPU 账号/密码；仅进程内存，登出清除。
    gpu_credentials: dict[tuple[str, str], GpuCredential]
    #: model_ref → provider 实例（admin 渠道编辑后原地增删改，v1.1 §5）
    providers: dict[str, LLMProvider] = field(default_factory=dict)
    #: config.local.toml 存取（admin 持久化出口；None = 无文件落点）
    local_store: LocalConfigStore | None = None
    #: 基底（config.toml）渠道 refs——不可删除（admin DELETE → 409 判定）
    base_model_refs: frozenset[str] = frozenset()
    #: 租户私有渠道：tenant_id → (ref → ModelConfig)——普通用户自建 API Key。
    tenant_models: dict[str, dict[str, "ModelConfig"]] = field(default_factory=dict)
    #: 租户私有渠道持久化（data/tenant_model_channels.json）
    tenant_model_store: "TenantModelStore | None" = None
    #: 租户私有节点持久化（data/tenant_hardware_nodes.json）
    tenant_node_store: "TenantNodeStore | None" = None
    #: 自定义计算节点持久化（admin 增删 GPU/CPU 节点；None=无文件落点）
    custom_node_store: "CustomNodeStore | None" = None
    #: 基底（config.toml）节点 id——不可删除（admin DELETE → 409 判定）
    base_node_ids: frozenset[str] = frozenset()
    #: 进行中的 Agent 运行（run_id -> asyncio.Task；关闭时兜底取消）
    runs: dict[str, object] = field(default_factory=dict)
    #: logicalcloud 真机适配器（技能执行/REST 轨迹复用；None=非真机模式）
    cloud_adapter: object | None = None
    #: ChemFlow 技能执行器（真机分子模拟 + 运行轨迹；None=运行时缺失）
    chemflow_skills: ChemFlowSkills | None = None
    #: ChemFlow 原生流水线按分子执行器（5 skill 作为一条链路；None=运行时缺失）
    chemflow_native: ChemFlowNative | None = None
    #: ChemFlow 真机运行模块（把导出门电路提交 logicalcloud QPU；None=不可用）
    chemflow_qpu: ChemFlowQpu | None = None
    #: 平台积分（点数）计费：对话/算力/真机三类消费扣分、账本与充值。
    billing: Billing = None  # type: ignore[assignment]
    #: 邮箱验证码签发/校验（注册验证；SMTP 或本地 outbox 投递）。
    email_verification: EmailVerificationService = None  # type: ignore[assignment]
    #: v1.20：人在回路确认闸门（request_confirmation 工具挂起等待，POST
    #: /conversations/{cid}/confirmations/{id} 唤醒）。
    confirmations: ConfirmationRegistry = None  # type: ignore[assignment]
    #: v1.30：量子金融 SSO 账号映射（平台 user_id → 上游账号），私有数据目录 JSON。
    finance_sso_store: "FinanceSsoStore | None" = None
    studio_runs: StudioJobs | None = None

    def spawn_run(self, run_id: str, coroutine) -> None:
        """登记并启动一次后台 Agent 运行。"""
        self.runs[run_id] = _spawn(coroutine)

    def provider_for(self, model_ref: str) -> LLMProvider:
        """取该渠道的 provider；未配置的 ref 是编程错误（入口已校验）。"""
        try:
            return self.providers[model_ref]
        except KeyError:
            raise NotFoundError("model channel", model_ref) from None

    def default_thinking_for(self, model_ref: str) -> str:
        """渠道默认思考程度（契约 §9 优先级中段；未知 ref 缺省 high）。"""
        entry = self.config.models.get(model_ref)
        return entry.default_thinking if entry is not None else "high"

    # ---------- 领域对象工厂（路由层共用，保证 id/时间戳一致） ----------

    def new_conversation(self, agent_id: str, title: str, tenant_id: str) -> "Conversation":
        """创建会话领域对象（id = c-N）。"""
        from qap.core.clock import utcnow_iso
        from qap.domain.models import Conversation

        return Conversation(
            id=self.idgen.next("c"),
            title=title,
            agent_id=agent_id,
            tenant_id=tenant_id,
            created_at=utcnow_iso(),
        )

    def new_message(
        self, conversation_id: str, role: str, content: str, agent_id: str
    ) -> "Message":
        """创建消息领域对象（id = m-N）。"""
        from qap.core.clock import utcnow_iso
        from qap.domain.models import Message

        return Message(
            id=self.idgen.next("m"),
            conversation_id=conversation_id,
            role=role,
            content=content,
            agent_id=agent_id,
            created_at=utcnow_iso(),
        )

    async def shutdown(self) -> None:
        """优雅关停：模拟器停止 + 未完成运行取消。"""
        if self.confirmations is not None:
            self.confirmations.cancel_all()  # v1.20：挂起确认按取消收束，防悬挂
        if self.studio_runs is not None:
            await self.studio_runs.close()
        await self.simulator.stop()
        for task in list(self.runs.values()):
            task.cancel()


def _spawn(coroutine):
    """create_task 的薄封装（done 回调捕获静默异常——调试 v1.9）。"""
    import asyncio
    import traceback

    task = asyncio.get_running_loop().create_task(coroutine)

    def _log_if_failed(t: asyncio.Task) -> None:
        if not t.cancelled() and t.exception() is not None:
            traceback.print_exception(
                type(t.exception()), t.exception(), t.exception().__traceback__
            )

    task.add_done_callback(_log_if_failed)
    return task


def build_app_state(
    config: AppConfig | LoadedConfig,
    *,
    cloud_adapter: "object | None" = None,
) -> AppState:
    """从已校验配置组装全部服务（构造顺序即依赖顺序）。

    接受 ``LoadedConfig``（生产路径：含 base/local 溯源与 plugins_dir 根）
    或裸 ``AppConfig``（测试注入：无文件溯源，plugins_dir/local 落点取
    CWD）。利用率模拟器是否启动由 ``main.py`` 的 lifespan 按
    ``config.hardware.simulated`` 决定（测试常关）。

    ``cloud_adapter``（v1.4）：``hardware.provider = "logicalcloud"`` 时的
    适配器注入点（测试传 FakeCloudProvider 包装；None 时按 config 构造
    真实 ``LQCloudProvider``——密钥缺失/云端不可达 → 启动 fail-fast）。
    """
    if isinstance(config, LoadedConfig):
        loaded = config
        app_config = loaded.config
        base_dir = loaded.base_path.parent
    else:
        app_config = config
        base_dir = Path.cwd()
        loaded = None
    idgen = IdGenerator()
    events = EventBus()
    # 用户数据根目录：默认 <base_dir>/data；部署可用 QAP_DATA_DIR 指到应用
    # 代码目录之外的私密目录（如 ~/qap-data，0700），避免用户数据进仓库。
    data_dir = resolve_data_dir(base_dir)
    # 积分计费：账户/账本落盘 tenant_credits.json（按租户隔离）。
    billing = Billing(
        app_config.billing,
        PointsStore(Path(data_dir) / "tenant_credits.json"),
    )
    # 邮箱验证码：配置 SMTP 时真实发信；否则本地 .eml outbox（开发回退）。
    email_verification = EmailVerificationService(
        app_config.auth.email_verification, base_dir=Path(data_dir)
    )
    # v1.9 持久化：config.storage.backend = "sqlite" → SQLite Store（重启
    # 不丢）；"memory" → 内存版（开发/测试）。接口签名一致（duck-typing）。
    storage_cfg = getattr(app_config, "storage", None)
    if storage_cfg is not None and storage_cfg.backend == "sqlite":
        from qap.domain.db import build_sqlite_stores, seed_persistent_ids
        import pathlib as _pl

        # 相对路径 → 挂到用户数据根目录下（默认 <base_dir>/data，设置了
        # QAP_DATA_DIR 则落在该私密目录），与积分账本/邮箱验证码一致；
        # 避免从 backend/ 启动时误用 backend/data/qap.db 而分裂成两个库。
        db_path = resolve_under_data_root(storage_cfg.db_path, base_dir, data_dir)
        sqlite_stores = build_sqlite_stores(db_path)
        seed_persistent_ids(sqlite_stores, idgen)
        conversations = sqlite_stores["conversations"]
        messages = sqlite_stores["messages"]
        tasks = sqlite_stores["tasks"]
        attachments = sqlite_stores["attachments"]
        auth_store = SqliteAuthStore(sqlite_stores["connection"])
    else:
        conversations = ConversationStore()
        messages = MessageStore()
        tasks = TaskStore()
        attachments = AttachmentStore()
        auth_store = MemoryAuthStore()
    tenants = TenantService(app_config.tenancy)
    default_tenant_id = app_config.tenancy.default_tenant
    tenant_template = next(
        tenant for tenant in app_config.tenancy.tenants if tenant.id == default_tenant_id
    )
    auth = AuthService(
        auth_store,
        tenants,
        tenant_template,
        admin_emails=frozenset(app_config.auth.admin_emails),
    )
    plugins = PluginRegistry(app_config.agents, base_dir=base_dir)
    # v1.4：logicalcloud 模式解析一次适配器（密钥缺失 → 此处 fail-fast），
    # 注册表实拉与步骤 runner 共用同一实例。
    cloud_adapter_resolved = cloud_adapter
    if app_config.hardware.provider == "logicalcloud" and cloud_adapter_resolved is None:
        cloud_adapter_resolved = make_cloud_adapter(app_config.hardware)
    # v1.10 自定义计算节点：data/custom_hardware_nodes.json 按 id 覆盖/追加
    # 进 hardware.nodes（同 id 覆盖基底 = 编辑），再构建注册表。
    from qap.hardware.node_store import CustomNodeStore
    from qap.core.config import HardwareNodeConfig as _NodeCfg

    base_node_ids = frozenset(n.id for n in app_config.hardware.nodes)
    custom_node_store = CustomNodeStore(Path(data_dir) / "custom_hardware_nodes.json")
    _existing = {n.id: n for n in app_config.hardware.nodes}
    for _raw in custom_node_store.load():
        try:
            _cfg = _NodeCfg.model_validate(_raw)
        except Exception:
            continue  # 损坏条目跳过（不阻断启动）
        _existing[_cfg.id] = _cfg
    app_config.hardware.nodes = list(_existing.values())
    nodes = build_node_registry(app_config.hardware, adapter=cloud_adapter_resolved)
    # v1.12 租户私有节点：data/tenant_hardware_nodes.json → 注册表（owner=租户）
    from qap.tenancy.node_store import TenantNodeStore
    from qap.domain.models import HardwareNode as _HNode
    from qap.hardware.metrics import build_initial_metrics as _bim
    from qap.hardware.registry import derive_host as _derive_host
    import random as _rnd

    tenant_node_store = TenantNodeStore(Path(data_dir) / "tenant_hardware_nodes.json")
    for _tid, _nodes_map in tenant_node_store.load_all().items():
        for _ref, _payload in _nodes_map.items():
            try:
                _cfg = _NodeCfg.model_validate({**_payload, "id": tenant_node_id(_tid, _ref)})
            except Exception:
                continue
            _hnode = _HNode(
                id=_cfg.id, kind=_cfg.kind, name=_cfg.name, model=_cfg.model,
                capacity=_cfg.capacity, status=_cfg.status,
                host=_cfg.host or _derive_host(_cfg.kind, _cfg.name, _cfg.model),
                owner=_tid, metrics=_bim(_cfg, _rnd.Random()),
            )
            try:
                nodes.upsert(_hnode, simulated=True, exec_url=_cfg.exec_url)
            except Exception:
                continue
    allocator = Allocator(nodes, events)
    gpu_credentials: dict[tuple[str, str], GpuCredential] = {}

    def emit_step_artifact(task, step, artifact_type: str, title: str, payload: dict):
        """quantum 步真实计数的产物发射（v1.4 §9）。

        - 构造并校验 Artifact（非法载荷在此即拒绝）；
        - 立即经 EventBus 推 ``artifact.created``（载荷含归属消息锚点
          ``task._message_id``——前端流式插卡，无需等任何 completed 帧）；
        - 锚点消息存在时把产物追加进其 artifacts 列表（会话刷新可见；
          message.completed 早已发出，后续到达仅经 artifact.created 流式
          呈现——契约 §7 v1.4 设计）。
        """
        artifact = Artifact(
            id=idgen.next("a"), type=artifact_type, title=title, payload=payload
        )
        message_id = getattr(task, "_message_id", None)
        events.publish(
            "artifact.created",
            {
                "conversation_id": task.conversation_id,
                "message_id": message_id,
                "artifact": artifact.model_dump(),
            },
            conversation_id=task.conversation_id,
        )
        if message_id:
            for message in messages.list(task.conversation_id):
                if message.id == message_id:
                    message.artifacts.append(artifact)
                    break
        return artifact

    def _billing_breakdown(task) -> list[dict]:
        """按步骤汇总账单：cpu/gpu 按墙面秒、quantum 按 shots（真机）。

        落在用户自带服务器（私有节点）上的步骤不计算力积分（见 billing.breakdown）。
        """
        return build_breakdown(task, billing, nodes)

    def on_task_finished(task) -> None:
        """任务终态 → 释放并发额度 + 按步骤汇总扣积分（对话另计）。"""
        tenants.release_task(task.tenant_id, task.id)
        try:
            breakdown = _billing_breakdown(task)
            if breakdown:
                billing.charge_task(task.tenant_id, breakdown)
        except Exception:  # 计费失败不应影响任务终态处理
            import logging
            logging.getLogger("qap.billing").exception(
                "charge_task failed for %s", getattr(task, "id", "?")
            )

    scheduler = Scheduler(
        app_config.scheduler,
        allocator,
        events,
        # v1.9 SQLite：状态迁移同步落库（内存态时 persister 为 None 不影响）
        task_persister=(tasks.update if hasattr(tasks, "update") else None),
        # v1.7 分层 runner：classical code 步 → 计算节点 worker 分发；
        # 其余（quantum 真机/无码负载）→ CloudStepRunner 既有语义
        runner=CodeDispatchRunner(
            nodes,
            CloudStepRunner(
                adapter=cloud_adapter_resolved,
                registry=nodes,
                events=events,
                artifact_emitter=emit_step_artifact,
            ),
            credential_lookup=lambda tenant_id, node_id: gpu_credentials.get(
                (tenant_id, node_id)
            ),
        ),
        on_task_finished=on_task_finished,
    )
    simulator = UtilizationSimulator(nodes, events, app_config.hardware.tick_seconds)
    # ChemFlow 是 App 自带插件中的独立 Python 3.11 运行时；平台只经该插件
    # 的 CLI 子进程调用，不把其依赖混入 QAP 后端环境。未发现命令时保持
    # None，由 chemflow Agent 在工具调用时明确报告不可用。
    chemflow_runtime = ChemFlowRuntime.discover(app_config.chemflow, base_dir, data_dir=data_dir)
    # ChemFlow 技能执行器：PySCF 在插件 py3.11 运行时内计算，真机采样复用
    # 启动期解析的 logicalcloud 适配器；缺失运行时则保持 None。
    chemflow_skills = ChemFlowSkills.discover(
        app_config.chemflow,
        base_dir,
        cloud_adapter=cloud_adapter_resolved,
        node_registry=nodes,
        data_dir=data_dir,
    )
    # ChemFlow 原生流水线：按分子跑 agent run（签名密钥仅存 secrets）。
    try:
        from qap.core.secrets import find_secrets_dir

        _secrets_dir = find_secrets_dir(start=base_dir)
    except Exception:
        _secrets_dir = None
    chemflow_native = ChemFlowNative.discover(
        app_config.chemflow, base_dir, _secrets_dir, node_registry=nodes, data_dir=data_dir
    )
    # 真机运行模块：仅当原生流水线与真机适配器都在时才可提交（否则端点如实报不可用）。
    chemflow_qpu = (
        ChemFlowQpu(chemflow_native, chemflow_skills, chemflow_native.output_dir)
        if chemflow_native is not None and chemflow_skills is not None
        else None
    )
    # QCL 量子化学语言运行时：Agent 写的 QCL 源码在其独立 Python 3.11（已 maturin
    # 安装 qcl-chemistry）里真跑；未发现时 None（工具调用如实报告不可用）。
    qcl_runner = QclRunner.discover(app_config.chemflow, base_dir)
    # v1.20：确认闸门（与 EventBus 同为进程内存态；工具与 HTTP 路由共用同一实例）
    confirmations = ConfirmationRegistry(events, idgen)
    tools = PlatformTools(
        idgen,
        tenants,
        scheduler,
        tasks,
        nodes.snapshot,
        events=events,
        chemflow=chemflow_runtime,
        skills=chemflow_skills,
        native=chemflow_native,
        qcl=qcl_runner,
        confirmations=confirmations,
    )

    # Provider 表：model_ref → provider 实例（真实渠道，密钥调用时读取）。
    # 存于 providers dict 并挂到 state：admin 渠道编辑（v1.1 §5）原地增删改。
    providers: dict[str, LLMProvider] = {
        ref: create_provider(entry) for ref, entry in app_config.models.items()
    }
    # v1.11 租户私有渠道：data/tenant_model_channels.json → 命名空间 providers
    from qap.tenancy.model_store import TenantModelStore
    from qap.core.config import ModelConfig as _ModelCfg

    tenant_model_store = TenantModelStore(Path(data_dir) / "tenant_model_channels.json")
    # v1.30：量子金融 SSO 账号映射（user_id → 上游 username/password）
    from qap.api.finance_sso import FinanceSsoStore

    finance_sso_store = FinanceSsoStore(Path(data_dir) / "finance_sso_accounts.json")
    tenant_models: dict[str, dict[str, _ModelCfg]] = {}
    for _tid, _channels in tenant_model_store.load_all().items():
        bucket: dict[str, _ModelCfg] = {}
        for _ref, _payload in _channels.items():
            try:
                _cfg = _ModelCfg.model_validate(_payload)
            except Exception:
                continue  # 损坏条目跳过（不阻断启动）
            bucket[_ref] = _cfg
            providers[tenant_ref(_tid, _ref)] = create_provider(_cfg)
        tenant_models[_tid] = bucket
    def attachment_parts(message) -> list:
        """带附件的 user 消息 → AttachmentPart 序列（v1.3 §5/§9）。

        text：UTF-8 解码并截断 200k 字符（替换非法字节）；image：base64；
        file：仅元数据（provider 侧只标注不注入）。附件记录丢失（重启后
        内存态清空等）时跳过该附件——消息里的 meta 仍保留展示。
        """
        import base64 as _base64

        from qap.agents.providers.base import AttachmentPart

        parts = []
        for meta in message.attachments:
            record = attachments._items.get(meta.id)  # noqa: SLF001 - 同组装根
            if record is None or record.conversation_id != message.conversation_id:
                continue
            if meta.kind == "text":
                text = record.data.decode("utf-8", errors="replace")
                parts.append(
                    AttachmentPart(
                        id=meta.id, name=meta.name, mime=meta.mime, kind="text",
                        text=text[:TEXT_INJECTION_CHAR_LIMIT],
                    )
                )
            elif meta.kind == "image":
                parts.append(
                    AttachmentPart(
                        id=meta.id, name=meta.name, mime=meta.mime, kind="image",
                        data_base64=_base64.b64encode(record.data).decode("ascii"),
                    )
                )
            else:
                parts.append(
                    AttachmentPart(id=meta.id, name=meta.name, mime=meta.mime, kind="file")
                )
        return parts

    runtime = AgentRuntime(
        plugins,
        # 闭包与 state.providers 共享同一 dict：admin 渠道增删改即时生效
        lambda model_ref: providers[model_ref],
        tools,
        events,
        default_thinking_for=lambda ref: app_config.models[ref].default_thinking
        if ref in app_config.models
        else "high",
        attachment_resolver=attachment_parts,
        # v1.4：插件绑定 model_ref="default" 视为保留别名 → default_model_ref
        # （否则内置专家字面绑定过期渠道时 dispatch 走错渠道产出模板回复）
        model_ref_alias=lambda ref: app_config.agents.default_model_ref
        if ref == "default"
        else ref,
    )
    tools.bind_dispatcher(runtime.run_subagent)  # dispatch_agent 执行器（§8）

    async def execute_agent_step(task, step) -> str:
        """agent 步的子运行执行器（v1.3：时长=子运行真实总时长，measured）。

        - 目标专家与指令来自步规格 ``workload.{agent_id, instruction}``
          （缺省 echo + 步名，保证任何 agent 步都有真实子运行）；
        - **一次一层**：dispatch 子运行内提交的任务（``_submit_depth ≥ 1``）
          其 agent 步不可再分派 → 该步失败（诚实报错，不静默降级）；
        - 子运行期间子 Agent 经 submit_task 提交的任务自动挂
          ``step.subtask_id``（step_context 运行时上下文）；
        - 子运行产物（emit_artifact）无消息锚点，仅计入运行即弃——
          agent 步的可观察输出是 detail 与 subtask 链接；
        - 内存不可得（跨多个 await 的真实子运行，tracemalloc 无法归因）
          → ``peak_memory_mb`` 保持 null（契约语义）。
        """
        from qap.agents.plugins import ORCHESTRATOR_ID
        from qap.agents.tools import ToolContext
        from qap.orchestrator.step_context import dispatch_step_scope

        if task._submit_depth >= 1:
            raise SchedulingError(
                f"nested dispatch not allowed: task {task.id!r} was submitted "
                "during a dispatch sub-run (depth=1); its agent steps cannot "
                "dispatch again"
            )
        workload = dict(step.workload or {})
        agent_id = str(workload.get("agent_id") or "echo")
        instruction = str(workload.get("instruction") or step.name)
        parent = ToolContext(
            conversation_id=task.conversation_id,
            tenant_id=task.tenant_id,
            agent_id=ORCHESTRATOR_ID,
            message_id="m-0",  # 影子锚点：子运行不落库不推 SSE（run_subagent 语义）
            run_key=f"{task.id}:{step.id}",
        )
        with dispatch_step_scope(step):
            result = await runtime.run_subagent(parent, agent_id, instruction)
        if "error" in result:
            raise SchedulingError(
                f"dispatch_agent {agent_id!r} failed: "
                f"{result.get('error')}: {result.get('message')}"
            )
        reply = str(result.get("reply") or "")
        return (
            f"dispatch_agent {agent_id!r} sub-run completed (measured): {reply[:160]}"
        )

    scheduler.bind_agent_executor(execute_agent_step)

    # 插件管理：安装目录相对路径以基底配置目录解析；本地覆盖层同目录
    plugins_dir: Path | None = None
    if app_config.agents.plugins_dir.strip():
        candidate = Path(app_config.agents.plugins_dir).expanduser()
        plugins_dir = candidate if candidate.is_absolute() else base_dir / candidate
    local_store = LocalConfigStore(base_dir / LOCAL_CONFIG_FILENAME)
    plugin_manager = PluginManager(plugins, plugins_dir, local_store)
    return AppState(
        config=app_config,
        idgen=idgen,
        events=events,
        conversations=conversations,
        messages=messages,
        tasks=tasks,
        attachments=attachments,
        tenants=tenants,
        auth=auth,
        plugins=plugins,
        nodes=nodes,
        allocator=allocator,
        scheduler=scheduler,
        simulator=simulator,
        runtime=runtime,
        tools=tools,
        plugin_manager=plugin_manager,
        gpu_credentials=gpu_credentials,
        providers=providers,
        local_store=local_store,
        base_model_refs=loaded.base_model_refs if loaded else frozenset(app_config.models),
        tenant_models=tenant_models,
        tenant_model_store=tenant_model_store,
        tenant_node_store=tenant_node_store,
        custom_node_store=custom_node_store,
        base_node_ids=base_node_ids,
        cloud_adapter=cloud_adapter_resolved,
        chemflow_skills=chemflow_skills,
        chemflow_native=chemflow_native,
        chemflow_qpu=chemflow_qpu,
        billing=billing,
        email_verification=email_verification,
        confirmations=confirmations,
        finance_sso_store=finance_sso_store,
        studio_runs=StudioJobs.configured(
            app_config.chemflow,
            exec_url=nodes.exec_endpoint(app_config.chemflow.studio_node_id),
        ),
    )
