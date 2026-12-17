"""Agent 运行时：Provider 流式 → 工具循环 → SSE（契约 §8 Runtime 工具循环）。

循环（每轮）：
``system_prompt + 历史 → provider.stream`` —— ThoughtDelta 实时进 SSE
``message.reasoning`` 并累加 ``Message.reasoning``（v1.1：思考先行），
TextDelta 实时进 SSE ``message.delta``；ToolCall 交 :class:`PlatformTools`
执行并把结构化结果回填历史（assistant.tool_calls + tool 消息），直至纯
文本轮或安全上限。

思考程度（v1.1 §9）：``run()`` 接受可选的 ``thinking_level``（消息级），
与 ``model_ref``（消息级渠道覆盖）一起解析——优先级：消息级
``thinking_level`` > 所选渠道 ``default_thinking``（缺省 "high"）。

终止语义：
- 纯文本轮（无工具调用）→ 正常收束；
- ProviderErrorEvent → 发布 SSE ``error`` 事件，以**已积累的部分文本**收束
  （前端拿到 message.completed 归属与闭合，而非悬空增量）；
- 轮次达到 :data:`MAX_TOOL_LOOP_TURNS` → 强制收束（防剧本/模型死循环）。

收束统一动作：把 ``ToolContext.pending_artifacts`` 落到 assistant 消息，
发布 ``message.completed``（载荷含 content、artifacts 与 reasoning 全文，
契约 §7）。
"""

from __future__ import annotations

import re
from typing import Callable, Sequence

from qap.agents.chemflow_runtime import CHEMFLOW_AGENT_ID
from qap.agents.plugins import AgentPlugin, PluginRegistry
from qap.agents.providers.base import (
    CompletionRequest,
    LLMProvider,
    ProviderErrorEvent,
    TextDelta,
    ThoughtDelta,
    ToolCall,
    ToolCallRecord,
    TurnCompleted,
)
from qap.agents.tools import PlatformTools, ToolContext, extract_board_payload
from qap.core.errors import NotFoundError
from qap.domain.models import Artifact, Conversation, Message, MessageStep
from qap.events.bus import EventBus

#: 工具循环安全上限（轮）：脚本化测试替身需要 2 轮；真实模型偶发多轮工具
#: 工具循环安全上限（防死循环）。v1.6 调研：真实真机工作流（编排 dispatch +
#: 多机提交 + query_task_results 轮询 + 最终分析）在 8 轮内收不住——真实
#: 联调实测一次 QNN 全流程需 12+ 轮；24 轮兼顾安全与真实工作流长度。
MAX_TOOL_LOOP_TURNS = 24
#: dispatch_agent 嵌套深度上限（契约 §8 v1.1：深度=1，子 Agent 不可再分派）
MAX_DISPATCH_DEPTH = 1


#: ``message.step`` 里 tool.result 的截断上限（字符）——避免把大段工具输出
#: 整个塞进消息 JSON；完整结果仍留在对话历史里回传给模型。
MAX_STEP_RESULT_CHARS = 2000


class _StepTimeline:
    """assistant 消息的「思考 / 工具调用」步骤时间线（v1.18）。

    仅在主运行（stream_to_sse=True）启用：把 ThoughtDelta 归入当前思考段
    （相邻思考增量合并；遇到工具调用后下一次思考开新段），把每次
    ToolCall 记成一条 tool 步骤，并通过 SSE ``message.step`` 实时同步给
    前端，保证对话里「思考 → 调工具 → 思考 → 调工具」一条一条按序显示。
    """

    def __init__(
        self, events: EventBus, conversation_id: str, message_id: str
    ) -> None:
        self._events = events
        self._conversation_id = conversation_id
        self._message_id = message_id
        self.steps: list[dict] = []

    def reasoning_delta(self, text: str, *, agent: str = "") -> None:
        if not text:
            return
        if self.steps and self.steps[-1].get("kind") == "reasoning":
            self.steps[-1]["content"] = str(self.steps[-1].get("content", "")) + text
            if agent and not self.steps[-1].get("agent"):
                self.steps[-1]["agent"] = agent
            self._publish(index=len(self.steps) - 1, delta=text)
        else:
            self.steps.append({"kind": "reasoning", "content": text, "agent": agent})
            self._publish(index=len(self.steps) - 1, step=dict(self.steps[-1]))

    def tool_call(self, name: str, arguments: str, *, agent: str = "") -> int:
        self.steps.append(
            {
                "kind": "tool",
                "tool": name,
                "arguments": arguments,
                "result": "",
                "status": "running",
                "agent": agent,
            }
        )
        index = len(self.steps) - 1
        self._publish(index=index, step=dict(self.steps[index]))
        return index

    def tool_result(self, index: int, result: str) -> None:
        if not 0 <= index < len(self.steps):
            return
        step = self.steps[index]
        step["result"] = result[:MAX_STEP_RESULT_CHARS]
        step["status"] = "completed"
        self._publish(index=index, step=dict(step))

    def _publish(
        self,
        *,
        index: int,
        step: dict | None = None,
        delta: str | None = None,
    ) -> None:
        payload: dict = {
            "conversation_id": self._conversation_id,
            "message_id": self._message_id,
            "index": index,
        }
        if step is not None:
            payload["step"] = step
        if delta is not None:
            payload["delta"] = delta
        self._events.publish(
            "message.step", payload, conversation_id=self._conversation_id
        )


class AgentRuntime:
    """一次对话运行的执行器（无内部状态，可并发复用）。"""

    def __init__(
        self,
        plugins: PluginRegistry,
        provider_for: Callable[[str], LLMProvider],
        tools: PlatformTools,
        events: EventBus,
        *,
        default_thinking_for: Callable[[str], str] | None = None,
        attachment_resolver: Callable[[Message], Sequence] | None = None,
        model_ref_alias: Callable[[str], str] | None = None,
    ) -> None:
        """``default_thinking_for(model_ref)`` 返回渠道默认思考程度（v1.1）。

        缺省闭包返回 "high"（契约 §9 优先级末端）；组装根注入
        ``config.models[ref].default_thinking`` 的真实查表。
        ``attachment_resolver(message)``（v1.3 §5）：把带附件的 user 消息
        解析为 ``AttachmentPart`` 序列（text 截断 200k / image base64），
        随中间表示进入 provider；None = 本部署不支持附件注入。
        """
        self._plugins = plugins
        self._provider_for = provider_for
        self._tools = tools
        self._events = events
        self._default_thinking_for = default_thinking_for or (lambda _ref: "high")
        self._attachment_resolver = attachment_resolver
        # v1.4 别名：插件绑定 model_ref == "default" → agents.default_model_ref
        # （真实联调缺陷修复：内置插件字面指向演示渠道会让 dispatch 专家
        #  产出模板回复；别名只作用于插件绑定，消息级覆盖保持字面）。
        self._model_ref_alias = model_ref_alias or (lambda ref: ref)

    # ---------- 入口 ----------

    async def run(
        self,
        conversation: Conversation,
        history: Sequence[Message],
        assistant: Message,
        *,
        model_ref: str | None = None,
        thinking_level: str | None = None,
    ) -> Message:
        """执行一轮 Agent 回复（history 含触发的用户消息）。

        :param assistant: 预创建的空 assistant 消息（API 层 202 已返回其 id）；
            本方法就地填充 content/reasoning/artifacts 并返回同一对象。
        :param model_ref: 消息级渠道覆盖（契约 §5 v1.1）；None 用插件绑定渠道。
        :param thinking_level: 消息级思考程度；None 用渠道 default_thinking。
        :raises NotFoundError: 会话绑定的 agent 未注册（API 层 404/422）。
        """
        plugin = self._plugins.get(conversation.agent_id)
        # 消息级覆盖优先且保持字面渠道语义；否则插件绑定经别名解析
        effective_ref = model_ref or self._model_ref_alias(plugin.model_ref)
        provider = self._provider_for(effective_ref)
        level = thinking_level or self._default_thinking_for(effective_ref)
        # 画板的修改请求带固定开头。只检查本轮用户消息，避免旧请求限制后续计算。
        user_input = next((m.content for m in reversed(history) if m.role == "user"), "")
        context = ToolContext(
            studio_edit_only=user_input.lstrip().startswith("【分子画板 · 仅修改代码】"),
            conversation_id=conversation.id,
            tenant_id=conversation.tenant_id,
            agent_id=plugin.id,
            message_id=assistant.id,
            run_key=f"{conversation.id}:{assistant.id}",
        )
        await self._drive(
            conversation, plugin, assistant, context, provider, list(history), level
        )
        return assistant

    async def run_subagent(
        self, parent: ToolContext, agent_id: str, instruction: str
    ) -> dict:
        """执行一次 dispatch_agent 子运行（契约 §8 v1.1，深度=1）。

        以目标专家的 system_prompt+tools 跑完整工具循环（不向 SSE 发布
        增量——回复文本作为工具结果回流 orchestrator）；专家的
        emit_artifact/submit_task 经共享的 ``pending_artifacts`` 与上下文
        归属当前会话与消息。返回结构化 dict（错误亦然，模型可自纠错）。
        """
        if parent.dispatch_depth >= MAX_DISPATCH_DEPTH:
            return {
                "error": "dispatch_denied",
                "message": "dispatch nesting depth exceeded (max 1)",
            }
        try:
            plugin = self._plugins.get(agent_id)
        except NotFoundError:
            return {
                "error": "agent_not_found",
                "message": f"no registered agent with id {agent_id!r}",
            }
        resolved_ref = self._model_ref_alias(plugin.model_ref)
        provider = self._provider_for(resolved_ref)
        level = self._default_thinking_for(resolved_ref)
        from qap.core.clock import utcnow_iso
        from qap.domain.models import Message as MessageModel

        # 子运行的"影子 assistant"：仅承载累积文本/思考，不落库不出 SSE
        shadow = MessageModel(
            id=parent.message_id,
            conversation_id=parent.conversation_id,
            role="assistant",
            content="",
            agent_id=plugin.id,
            created_at=utcnow_iso(),
        )
        sub_context = ToolContext(
            studio_edit_only=parent.studio_edit_only,
            conversation_id=parent.conversation_id,
            tenant_id=parent.tenant_id,
            agent_id=plugin.id,
            message_id=parent.message_id,
            run_key=f"{parent.run_key}:dispatch:{plugin.id}",
            dispatch_depth=parent.dispatch_depth + 1,
        )
        # 产物归属：子 Agent 的 emit_artifact 直接进父消息的产物列表
        sub_context.pending_artifacts = parent.pending_artifacts
        from qap.domain.models import Conversation as ConversationModel

        carrier = ConversationModel(
            id=parent.conversation_id,
            title="",
            agent_id=plugin.id,
            tenant_id=parent.tenant_id,
            created_at=shadow.created_at,
        )
        history = [type(shadow)(id="m-0", conversation_id=carrier.id,
                                role="user", content=instruction,
                                agent_id=plugin.id, created_at=shadow.created_at)]
        # v1.4 实时外显：子运行全程映射为 agent.activity（契约 §7）——
        # dispatch_started → reasoning/text/tool 增量 → dispatch_completed
        # （成败都收束；正文增量不进 message.delta，避免与父运行混淆）。
        self._publish_activity(
            parent.conversation_id, parent.message_id, plugin.id, "dispatch_started"
        )
        try:
            shadow, failure = await self._drive(
                carrier, plugin, shadow, sub_context, provider, history, level,
                stream_to_sse=False, activity=True,
                timeline=getattr(parent, "step_timeline", None),
            )
        finally:
            self._publish_activity(
                parent.conversation_id, parent.message_id, plugin.id,
                "dispatch_completed",
            )
        if failure is not None:
            return {"error": "provider_error", "message": failure}
        if sub_context.cancelled_by_user:
            # v1.20：子专家在确认闸门被用户「取消」→ 把取消信号传回父运行
            # （父循环看到 context.cancelled_by_user 后同样立即收束）。
            parent.cancelled_by_user = True
            return {
                "cancelled": True,
                "decision": "cancel",
                "agent_id": plugin.id,
                "reply": shadow.content,
                "message": "用户取消了后续计算，请立即停止并简短告知用户已取消。",
            }
        return {"reply": shadow.content, "agent_id": plugin.id}

    # ---------- 主循环（会话运行与子运行共用骨架） ----------

    async def _drive(
        self,
        conversation: Conversation,
        plugin: AgentPlugin,
        assistant: Message,
        context: ToolContext,
        provider: LLMProvider,
        history: Sequence[Message],
        thinking_level: str,
        *,
        stream_to_sse: bool = True,
        activity: bool = False,
        timeline: "_StepTimeline | None" = None,
    ) -> tuple[Message, str | None]:
        """工具循环骨架；``stream_to_sse=False`` 为 dispatch 子运行（§8）。

        子运行与主运行的差异：不向 SSE 发布增量与完成事件（其回复作为
        工具结果回流 orchestrator）、不落库（无独立 assistant 消息语义）；
        provider 故障仍发布 SSE ``error``（诚实遥测）。
        ``activity=True``（v1.4 §7）：子运行的 ProviderEvent 逐条映射为
        ``agent.activity``（phase= reasoning_delta/text_delta/tool_call）。

        :returns: (累积后的 assistant, 失败消息或 None)。
        """
        # 中间表示历史（含本轮用户消息；跳过无文本内容的历史噪音）
        turns: list[dict] = [
            self._turn_for(message) for message in history if message.content
        ]
        text_buffer: list[str] = []
        reasoning_buffer: list[str] = []
        if timeline is None and stream_to_sse:
            timeline = _StepTimeline(self._events, conversation.id, assistant.id)
        # 子运行共享主运行的时间线（dispatch 专家的思考/工具调用按序并入）
        context.step_timeline = timeline
        tool_specs = [spec for spec in self._combined_tool_specs(plugin) if context.allows_tool(spec["name"])]
        failure: str | None = None
        try:
            for turn_index in range(MAX_TOOL_LOOP_TURNS):
                request = CompletionRequest(
                    model=plugin.model_ref,
                    messages=list(turns),
                    system=plugin.system_prompt,
                    tools=tool_specs,
                    metadata={"run_key": context.run_key, "agent_id": plugin.id},
                    thinking_level=thinking_level,  # type: ignore[arg-type]
                )
                calls, stop_reason, failure = await self._stream_turn(
                    conversation, assistant, context, provider, request,
                    text_buffer, reasoning_buffer, stream_to_sse, activity,
                    timeline=timeline,
                )
                if failure is not None or not calls:
                    break  # 出错或纯文本轮 → 收束
                # 回填：assistant 工具调用记录 + 各工具结果
                turns.append(
                    {
                        "role": "assistant",
                        "content": "",
                        "tool_calls": calls,
                    }
                )
                cancelled = False
                for record in calls:
                    step_index = (
                        timeline.tool_call(
                            record.name, record.arguments, agent=context.agent_id
                        )
                        if timeline is not None
                        else -1
                    )
                    result = await self._tools.execute(context, record.name, record.arguments)
                    if timeline is not None:
                        timeline.tool_result(step_index, result)
                    turns.append(
                        {
                            "role": "tool",
                            "tool_call_id": record.id,
                            "name": record.name,
                            "content": result,
                        }
                    )
                    if context.cancelled_by_user:
                        # v1.20：用户在确认闸门选择「取消」→ 本轮的其余工具
                        # 调用不再执行，整个工具循环也就此终止。
                        cancelled = True
                        break
                if cancelled:
                    # 把「已取消」并进回复正文（流式场景要发一条 message.delta，
                    # 否则前端按 streamedText 优先会看不到这句话）。
                    note = "\n\n已按你的选择取消，未执行后续计算。"
                    if not text_buffer:
                        note = note.strip()
                    text_buffer.append(note)
                    if stream_to_sse:
                        self._events.publish(
                            "message.delta",
                            {
                                "conversation_id": conversation.id,
                                "message_id": assistant.id,
                                "delta": note,
                            },
                            conversation_id=conversation.id,
                        )
                    break
            else:  # for-else：轮次耗尽
                text_buffer.append("（已达工具循环轮次上限，回复在此收束。）")
        finally:
            if timeline is not None:
                assistant.steps = [MessageStep(**step) for step in timeline.steps]
            self._finalize(
                conversation, assistant, context,
                text_buffer, reasoning_buffer, failure,
                stream_to_sse=stream_to_sse,
                history=history,
            )
        return assistant, failure

    # ---------- 单轮流处理 ----------

    async def _stream_turn(
        self,
        conversation: Conversation,
        assistant: Message,
        context: ToolContext,
        provider: LLMProvider,
        request: CompletionRequest,
        text_buffer: list[str],
        reasoning_buffer: list[str],
        stream_to_sse: bool,
        activity: bool = False,
        timeline: "_StepTimeline | None" = None,
    ) -> tuple[list[ToolCallRecord], str | None, str | None]:
        """消费一次 provider 流。

        ``activity=True``（v1.4）：dispatch 子运行期把 ThoughtDelta/TextDelta/
        ToolCall 逐条映射为 ``agent.activity``（phase= reasoning_delta/
        text_delta/tool_call；正文不进 message.delta，与父运行流不混淆）。

        :returns: (本轮工具调用记录, stop_reason, 失败消息或 None)。
        """
        calls: list[ToolCallRecord] = []
        stop_reason: str | None = None
        failure: str | None = None
        async for event in provider.stream(request):
            if isinstance(event, ThoughtDelta):
                reasoning_buffer.append(event.text)
                assistant.reasoning = "".join(reasoning_buffer)
                if stream_to_sse:
                    self._events.publish(
                        "message.reasoning",
                        {
                            "conversation_id": conversation.id,
                            "message_id": assistant.id,
                            "delta": event.text,
                        },
                        conversation_id=conversation.id,
                    )
                    if timeline is not None:
                        timeline.reasoning_delta(event.text, agent=context.agent_id)
                elif activity:
                    self._publish_activity(
                        conversation.id, assistant.id, context.agent_id,
                        "reasoning_delta", delta=event.text,
                    )
                    if timeline is not None:
                        timeline.reasoning_delta(event.text, agent=context.agent_id)
            elif isinstance(event, TextDelta):
                text_buffer.append(event.text)
                assistant.content = "".join(text_buffer)
                if stream_to_sse:
                    self._events.publish(
                        "message.delta",
                        {
                            "conversation_id": conversation.id,
                            "message_id": assistant.id,
                            "delta": event.text,
                        },
                        conversation_id=conversation.id,
                    )
                elif activity:
                    self._publish_activity(
                        conversation.id, assistant.id, context.agent_id,
                        "text_delta", delta=event.text,
                    )
            elif isinstance(event, ToolCall):
                calls.append(
                    ToolCallRecord(
                        id=f"call-{context.run_key}-{len(calls)}",
                        name=event.name,
                        arguments=event.arguments,
                    )
                )
                if activity and not stream_to_sse:
                    self._publish_activity(
                        conversation.id, assistant.id, context.agent_id,
                        "tool_call",
                        tool={"name": event.name, "arguments": event.arguments},
                    )
            elif isinstance(event, ProviderErrorEvent):
                failure = event.message
                # 契约 §7：provider 故障（超时等）走 error 事件
                self._events.publish(
                    "error",
                    {"code": "provider_error", "message": event.message},
                    conversation_id=conversation.id,
                )
            elif isinstance(event, TurnCompleted):
                stop_reason = event.stop_reason
        return calls, stop_reason, failure

    def _publish_activity(
        self,
        conversation_id: str,
        message_id: str,
        agent_id: str,
        phase: str,
        *,
        delta: str | None = None,
        tool: dict | None = None,
    ) -> None:
        """发布一条 ``agent.activity``（契约 §7 v1.4；seq 由总线注入）。"""
        payload: dict = {
            "conversation_id": conversation_id,
            "message_id": message_id,
            "agent_id": agent_id,
            "phase": phase,
        }
        if delta is not None:
            payload["delta"] = delta
        if tool is not None:
            payload["tool"] = tool
        self._events.publish("agent.activity", payload, conversation_id=conversation_id)

    # ---------- 收束 ----------

    @staticmethod
    def _molecule_signature(artifact: Artifact) -> tuple[str, str, str] | None:
        """molecule 卡片去重签名（label + run_id + XYZ 内容）；非 molecule 返回 None。"""
        if artifact.type != "molecule":
            return None
        payload = artifact.payload or {}
        return (
            str(payload.get("label") or artifact.title or ""),
            str(payload.get("run_id") or ""),
            str(payload.get("content") or ""),
        )

    def _converge_repeated_cards(
        self, history: Sequence[Message], assistant: Message
    ) -> None:
        """v1.22：同一分子结果被重复请求时的卡片收敛（确定性，不依赖模型自觉）。

        背景：用户连续重复同一个计算请求时（缓存命中），Agent 有时直接凭
        历史复述结果、不再调工具 → 新消息**没有任何卡片**（「计算结果报告
        没有了」）；而真去调工具时又会把**同一张分子结构卡片**一条条重复
        贴出来。这里做两件收敛：

        1. **去重分子结构卡片**：与历史 assistant 消息里完全同签名的
           ``molecule`` 卡片不再重复出现（整段对话只保留第一次）；
        2. **补回计算结果卡片**：本条消息没有 ``result`` 卡片、但正文里引用
           了某个 run_id（历史卡片的 payload.run_id 命中）时，把历史里该
           run 的 ``result`` / ``code`` 卡片复制一份（新 artifact id）挂到
           本条消息，让结果报告始终在。
        """
        seen_molecules: set[tuple[str, str, str]] = set()
        prior_run_ids: set[str] = set()
        for message in history:
            if message.role != "assistant":
                continue
            for artifact in message.artifacts or []:
                signature = self._molecule_signature(artifact)
                if signature is not None:
                    seen_molecules.add(signature)
                run_id = str((artifact.payload or {}).get("run_id") or "")
                if run_id:
                    prior_run_ids.add(run_id)

        # 1) 去重：历史里已经出现过的同一张分子结构卡片不再重复贴
        kept: list[Artifact] = []
        for artifact in assistant.artifacts:
            signature = self._molecule_signature(artifact)
            if signature is not None and signature in seen_molecules:
                continue
            kept.append(artifact)
        assistant.artifacts = kept

        # 2) 补回：无 result 卡片但正文引用了历史 run → 复制 result / code
        if any(a.type == "result" for a in assistant.artifacts):
            return
        content = assistant.content or ""
        mentioned = {rid for rid in prior_run_ids if rid in content}
        mentioned.update(re.findall(r"run[=/]([A-Za-z0-9_\-]+)", content))
        if not mentioned:
            return
        prior: list[Artifact] = []
        for message in reversed(history):
            if message.role != "assistant":
                continue
            for artifact in message.artifacts or []:
                if artifact.type not in ("result", "code"):
                    continue
                run_id = str((artifact.payload or {}).get("run_id") or "")
                if run_id and run_id in mentioned:
                    prior.append(artifact)
            if prior:
                break
        for artifact in prior:
            assistant.artifacts.append(self._tools.fork_artifact(artifact))

    def _finalize(
        self,
        conversation: Conversation,
        assistant: Message,
        context: ToolContext,
        text_buffer: list[str],
        reasoning_buffer: list[str],
        failure: str | None,
        *,
        stream_to_sse: bool = True,
        history: Sequence[Message] | None = None,
    ) -> None:
        """统一收束：落 content/reasoning/artifacts；主运行发布
        ``message.completed``（子运行不发布——其回复经工具结果回流）。"""
        assistant.content = "".join(text_buffer)
        assistant.reasoning = "".join(reasoning_buffer)
        assistant.artifacts = list(context.pending_artifacts)
        if not stream_to_sse:
            return
        # 兜底：模型有时只在正文里贴结构/QCL 代码块，却没真正调用
        # open_molecule_board。这里自动补发 studio.inject，保证画板能打开。
        mentions_board = "画板" in assistant.content or "molecule board" in assistant.content.lower()
        if not context.studio_injected and mentions_board:
            payload = extract_board_payload(assistant.content)
            if payload is not None:
                fmt, body, label = payload
                self._events.publish(
                    "studio.inject",
                    {
                        "conversation_id": conversation.id,
                        "message_id": assistant.id,
                        "format": fmt,
                        "content": body,
                        "label": label or None,
                    },
                    conversation_id=conversation.id,
                )
                context.studio_injected = True
                # 与 open_molecule_board 一致：兜底推送也落一张对话内 `molecule` 结果卡片
                self._tools.record_molecule_artifact(
                    context, fmt=fmt, content=body, label=label or ""
                )
                assistant.artifacts = list(context.pending_artifacts)
        # v1.22：重复请求同一分子结果时收敛卡片（去重结构卡片、补回结果卡片）
        self._converge_repeated_cards(list(history or []), assistant)
        self._events.publish(
            "message.completed",
            {
                "conversation_id": conversation.id,
                "message_id": assistant.id,
                # 完成帧自带全文：即使实时增量因断线/重启丢失，前端仍能
                # 立即闭合消息，无需等用户刷新后重新拉取历史。
                "content": assistant.content,
                "artifacts": [a.model_dump() for a in assistant.artifacts],
                "reasoning": assistant.reasoning,
                "steps": [s.model_dump() for s in assistant.steps],
            },
            conversation_id=conversation.id,
        )

    # ---------- 内部 ----------

    def _combined_tool_specs(self, plugin: AgentPlugin) -> list:
        """平台工具 + 插件领域工具的合并声明（平台工具在前，稳定次序）。"""
        specs: list = list(PlatformTools.specs())
        if plugin.id == CHEMFLOW_AGENT_ID:
            specs.extend(PlatformTools.chemflow_specs())
        specs.extend(
            {"name": t.name, "description": t.description, "parameters": t.parameters}
            for t in plugin.tools
        )
        return specs

    def _turn_for(self, message: Message) -> dict:
        """历史消息 → provider 中间表示；带附件的 user 消息附加 AttachmentPart
        序列（v1.3：provider 负责把 text 注入上下文 / image 转 wire 格式；
        resolver 缺失或无附件时与既有行为完全一致）。"""
        turn = {"role": message.role, "content": message.content}
        if (
            message.role == "user"
            and message.attachments
            and self._attachment_resolver is not None
        ):
            parts = list(self._attachment_resolver(message))
            if parts:
                turn["attachments"] = parts
        return turn
