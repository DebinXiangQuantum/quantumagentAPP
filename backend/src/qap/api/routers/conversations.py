"""会话路由：创建/查询/发消息/会话 SSE 流（契约 §5）。

``POST …/messages`` 语义（契约 §5）：立即落库用户消息并返回 202
``{"message_id", "run_id"}``；message_id 是**预创建的 assistant 消息** id
（增量归它），Agent 运行异步执行，产物经会话 SSE 推送。
"""

from __future__ import annotations

from typing import Any

from typing import Literal

from fastapi import APIRouter, Depends, Query, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from qap.api.deps import get_state, require_tenant
from qap.api.sse import event_stream
from qap.api.state import AppState
from qap.billing.ownership import is_user_owned_model_ref
from qap.core.errors import ConflictError, NotFoundError, ValidationFailed
from qap.tenancy.service import TenantContext

router = APIRouter(tags=["conversations"], dependencies=[Depends(require_tenant)])


class CreateConversationRequest(BaseModel):
    """POST /conversations 请求体。

    ``agent_id``（v1.1 §4）可选：缺省绑定内置编排 Agent ``orchestrator``，
    由其按任务自主 dispatch_agent 到领域专家。
    """

    model_config = ConfigDict(extra="forbid")

    agent_id: str | None = Field(default=None, min_length=1)
    title: str = ""


class PostMessageRequest(BaseModel):
    """POST …/messages 请求体（畸形体由 FastAPI 转 422）。

    v1.1（契约 §5）：``model_ref`` 覆盖本条消息使用的渠道（须存在于渠道
    池，未知值在路由层 422）；``thinking_level`` 覆盖思考程度（枚举校验
    交给 Literal → FastAPI 422）。两者优先级高于渠道 default_thinking。
    """

    model_config = ConfigDict(extra="forbid")

    content: str = Field(min_length=1)
    model_ref: str | None = Field(default=None, min_length=1)
    thinking_level: Literal["off", "low", "high", "max"] | None = None
    #: v1.3：随消息引用的附件（须属于本会话与本租户；未知/跨会话 → 422）
    attachment_ids: list[str] = Field(default_factory=list)


class ConfirmationDecisionRequest(BaseModel):
    """POST …/confirmations/{id} 请求体（v1.20 确认闸门）。

    ``decision`` 只接受 confirm / cancel（其余 → FastAPI 422）。
    """

    model_config = ConfigDict(extra="forbid")

    decision: Literal["confirm", "cancel"]


@router.get("/conversations")
async def list_conversations(
    limit: int = Query(default=50, ge=1, le=200),
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> list[dict]:
    """当前租户的会话列表（最新在前）。"""
    conversations = state.conversations.list_for_tenant(tenant.tenant_id, limit)
    return [conversation.model_dump() for conversation in conversations]


@router.post("/conversations", status_code=201)
async def create_conversation(
    payload: CreateConversationRequest,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """创建会话；agent_id 缺省 = orchestrator（v1.1），未知值 → 404。"""
    agent_id = payload.agent_id or "orchestrator"
    state.plugins.get(agent_id)  # 未知 agent → NotFoundError → 404
    conversation = state.new_conversation(agent_id, payload.title, tenant.tenant_id)
    state.conversations.add(conversation)
    return conversation.model_dump()


@router.delete("/conversations/{conversation_id}", status_code=204)
async def delete_conversation(
    conversation_id: str,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> Response:
    """删除会话及其聊天上下文、任务、消息与附件；运行中任务拒绝删除。"""
    state.conversations.get(conversation_id, tenant.tenant_id)  # 先做租户 404
    tasks = state.tasks.list_for_tenant(tenant.tenant_id, conversation_id)
    active = [task for task in tasks if task.status in {"pending", "running"}]
    if active:
        raise ConflictError(
            f"conversation {conversation_id!r} still has {len(active)} active task(s); "
            "wait for them to finish or cancel them before deleting"
        )

    # v1.20：会话删除前把挂起的确认按取消收束（防运行悬挂等确认）。
    state.confirmations.cancel_for_conversation(conversation_id)
    # 先删派生数据，最后删会话本身；任一步失败时不会留下“空壳会话”。
    state.tasks.delete_for_conversation(conversation_id, tenant.tenant_id)
    state.messages.delete_for_conversation(conversation_id)
    state.attachments.delete_for_conversation(conversation_id, tenant.tenant_id)
    state.conversations.delete(conversation_id, tenant.tenant_id)
    return Response(status_code=204)


@router.get("/conversations/{conversation_id}")
async def get_conversation(
    conversation_id: str,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """会话详情 + 全部消息（含 artifacts）。"""
    conversation = state.conversations.get(conversation_id, tenant.tenant_id)
    messages = state.messages.list(conversation_id)
    payload: dict[str, Any] = conversation.model_dump()
    payload["messages"] = [message.model_dump() for message in messages]
    return payload


@router.post("/conversations/{conversation_id}/messages", status_code=202)
async def post_message(
    conversation_id: str,
    payload: PostMessageRequest,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """落库用户消息并异步启动 Agent 运行（配额超限 → 429 + Retry-After）。

    v1.1：``model_ref`` 必须存在于渠道池（未知 → 422，契约 §5）；
    ``thinking_level`` 枚举校验由请求模型完成（非法 → 422）。
    """
    conversation = state.conversations.get(conversation_id, tenant.tenant_id)
    if payload.model_ref is not None and payload.model_ref not in state.config.models:
        raise ValidationFailed(
            f"unknown model_ref {payload.model_ref!r}; "
            f"available: {sorted(state.config.models)}"
        )
    # v1.3：附件引用校验（未知/跨会话/跨租户 → 422），元数据落到 user 消息
    attachment_records = [
        state.attachments.get_for_conversation(
            attachment_id, conversation.id, tenant.tenant_id
        )
        for attachment_id in payload.attachment_ids
    ]
    # 积分准入：余额不足 → 402（对话按 token/算力/真机综合扣分，见 billing）。
    state.billing.require_positive(tenant.tenant_id, action="对话")
    state.tenants.check_message_quota(tenant.tenant_id)
    state.tenants.record_message(tenant.tenant_id)

    user_message = state.new_message(
        conversation.id, "user", payload.content, conversation.agent_id
    )
    user_message.attachments = [record.meta() for record in attachment_records]
    state.messages.add(user_message)
    # 预创建空 assistant 消息：SSE 增量归属（契约 §5 message_id 语义）
    assistant = state.new_message(conversation.id, "assistant", "", conversation.agent_id)
    assistant.status = "running"  # v1.19：202 空占位尚未完成，前端不得据此对账收束
    state.messages.add(assistant)
    run_id = state.idgen.next("run")
    history = [m for m in state.messages.list(conversation.id) if m.id != assistant.id]
    async def _run_and_persist() -> None:
        """执行 Agent 运行并将最终消息状态持久化（v1.9 SQLite 兼容）。

        内存版 Store 按引用共享（就地修改即生效）；SQLite 版需要显式
        update() 落库——runtime.run() 修改 assistant 后由此处统一持久化。
        """
        try:
            await state.runtime.run(
                conversation,
                history,
                assistant,
                model_ref=payload.model_ref,
                thinking_level=payload.thinking_level,
            )
        finally:
            # v1.19：落库前标记已完成（含异常收束）——前端轮询对账只认 completed
            assistant.status = "completed"
            state.messages.update(assistant)  # content/reasoning/artifacts 落库
        # 对话计费：prompt=历史字符和，completion=assistant 正文字符数（估算 token）。
        # 用户自带 API 渠道（私有渠道 ref=user:<tenant>:<ref>）不消耗平台积分。
        if is_user_owned_model_ref(tenant.tenant_id, payload.model_ref):
            return
        try:
            prompt_chars = sum(len(m.content or "") for m in history)
            completion_chars = len(assistant.content or "")
            model_ref = payload.model_ref or conversation.agent_id
            state.billing.charge_chat(
                tenant.tenant_id, model_ref, prompt_chars, completion_chars
            )
        except Exception:  # 计费失败不应中断消息落库
            import logging
            logging.getLogger("qap.billing").exception("charge_chat failed")

    state.spawn_run(run_id, _run_and_persist())
    return {"message_id": assistant.id, "run_id": run_id}


@router.post("/conversations/{conversation_id}/confirmations/{confirmation_id}")
async def post_confirmation(
    conversation_id: str,
    confirmation_id: str,
    payload: ConfirmationDecisionRequest,
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> dict:
    """回应 Agent 的确认闸门（v1.20）：confirm=继续计算，cancel=停止。

    - 会话不属当前租户 → 404（与其他会话路由一致）；
    - confirmation 未知 / 已解决 / 不属于该会话 → 404。
    """
    state.conversations.get(conversation_id, tenant.tenant_id)  # 先做租户 404
    resolved = state.confirmations.resolve(
        confirmation_id, payload.decision, conversation_id=conversation_id
    )
    if not resolved:
        raise NotFoundError("confirmation", confirmation_id)
    return {"ok": True, "confirmation_id": confirmation_id, "decision": payload.decision}


@router.get("/conversations/{conversation_id}/stream")
async def conversation_stream(
    conversation_id: str,
    after: int | None = Query(default=None, ge=0),
    tenant: TenantContext = Depends(require_tenant),
    state: AppState = Depends(get_state),
) -> StreamingResponse:
    """会话 SSE 流：message.* / task.updated / error + 全局 hardware.updated。

    ``?after=<seq>`` 断线续传：先回放缓存（最近 1024 条）再跟随实时。
    """
    state.conversations.get(conversation_id, tenant.tenant_id)  # 404 语义
    subscription = state.events.subscribe(conversation_id)  # 先订阅…
    replayed = state.events.replay(after, conversation_id=conversation_id)  # …再回放
    return StreamingResponse(
        event_stream(state.events, subscription, replayed),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
