"""人在回路确认闸门（v1.20）：Agent 在关键步骤停下来问用户「确认 / 取消」。

为什么需要：
  分子计算等重操作代价高（真实跑数分钟 / 消耗积分）。用户要求 Agent 在
  「思考 → 出结构卡片 → 出代码卡片 → 给出拟用节点」之后**停下来**，
  由用户选择「确认」或「取消」，确认后才继续。

机制：
  - :class:`ConfirmationRegistry` 是进程内存态的待确认表；
  - 工具 ``request_confirmation`` 调 :meth:`request`：发布 SSE
    ``confirmation.requested`` 事件，然后 await 用户决定；
  - HTTP 层 ``POST /conversations/{cid}/confirmations/{id}`` 调
    :meth:`resolve` 唤醒等待中的运行；
  - 决定枚举：``confirm``（确认 → 继续）/ ``cancel``（取消 → 停止）/
    ``timeout``（超时未选择 → 视为取消，防止运行永久悬挂）。
  - 确认 id 形如 ``cf-N``（经 IdGenerator，前缀 ``cf`` 已登记）。

失败行为：
  - 未知 / 已解决 / 不属于该会话的 confirmation id → :meth:`resolve`
    返回 False（HTTP 层映射 404），不抛异常；
  - 等待期间运行被取消（shutdown 等）→ 登记项被清理，不遗留悬空 future。
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass

from qap.core.errors import ValidationFailed
from qap.events.bus import EventBus

#: 用户决定枚举（confirm / cancel）
CONFIRM = "confirm"
CANCEL = "cancel"
#: 超时未答 → 视为取消（不是用户显式取消，单独成值以供观测）
TIMEOUT = "timeout"
#: 客户端可提交的决定（timeout 只由服务端产生）
VALID_CLIENT_DECISIONS = frozenset({CONFIRM, CANCEL})

#: 默认等待上限（秒）：10 分钟。用户离开页面也不会让运行永久悬挂。
DEFAULT_CONFIRMATION_TIMEOUT_S = 600.0


@dataclass(frozen=True)
class ConfirmationOutcome:
    """一次确认请求的结局：请求 id + 决定（confirm/cancel/timeout）。"""

    id: str
    decision: str

    @property
    def confirmed(self) -> bool:
        """用户是否点了「确认」（只有显式 confirm 才算）。"""
        return self.decision == CONFIRM


@dataclass
class _PendingConfirmation:
    """一条挂起中的确认请求（未导出；外部只经公开方法访问）。"""

    id: str
    conversation_id: str
    message_id: str
    question: str
    summary: str
    future: "asyncio.Future[str]"


class ConfirmationRegistry:
    """待确认请求的内存登记表（单进程；与 EventBus 同为进程内状态）。"""

    def __init__(
        self,
        events: EventBus,
        idgen,
        *,
        timeout_s: float = DEFAULT_CONFIRMATION_TIMEOUT_S,
    ) -> None:
        """``idgen`` 需提供 ``next("cf")``（IdGenerator 协议）；``timeout_s`` > 0。"""
        if timeout_s <= 0:
            raise ValueError("timeout_s must be > 0")
        self._events = events
        self._idgen = idgen
        self._timeout_s = float(timeout_s)
        self._pending: dict[str, _PendingConfirmation] = {}

    # ---------- 只读快照 ----------

    @property
    def timeout_s(self) -> float:
        """等待用户决定的超时上限（秒）。"""
        return self._timeout_s

    def pending_ids(self) -> list[str]:
        """当前挂起的确认请求 id（按登记顺序；测试 / 调试用）。"""
        return list(self._pending)

    def get(self, confirmation_id: str) -> dict | None:
        """待确认请求的公开快照（测试 / 调试用）；不存在 → None。"""
        pending = self._pending.get(confirmation_id)
        if pending is None:
            return None
        return {
            "confirmation_id": pending.id,
            "conversation_id": pending.conversation_id,
            "message_id": pending.message_id,
            "question": pending.question,
            "summary": pending.summary,
        }

    # ---------- 发起 / 唤醒 ----------

    async def request(
        self,
        *,
        conversation_id: str,
        message_id: str,
        question: str,
        summary: str = "",
    ) -> ConfirmationOutcome:
        """发起一次确认：发 ``confirmation.requested`` 并等待用户决定。

        :raises ValidationFailed: ``question`` 为空（无意义的空询问）。
        :returns: :class:`ConfirmationOutcome`——超时按 ``timeout`` 收束。
        """
        question = (question or "").strip()
        if not question:
            raise ValidationFailed("request_confirmation requires a non-empty 'question'")
        loop = asyncio.get_running_loop()
        cid = self._idgen.next("cf")
        pending = _PendingConfirmation(
            id=cid,
            conversation_id=conversation_id,
            message_id=message_id,
            question=question,
            summary=(summary or "").strip(),
            future=loop.create_future(),
        )
        self._pending[cid] = pending
        self._events.publish(
            "confirmation.requested",
            {
                "conversation_id": conversation_id,
                "message_id": message_id,
                "confirmation_id": cid,
                "question": question,
                "summary": pending.summary,
                "expires_in_seconds": int(self._timeout_s),
            },
            conversation_id=conversation_id,
        )
        try:
            decision = await asyncio.wait_for(pending.future, timeout=self._timeout_s)
        except asyncio.TimeoutError:
            decision = TIMEOUT
        finally:
            self._pending.pop(cid, None)
        self._events.publish(
            "confirmation.resolved",
            {
                "conversation_id": conversation_id,
                "message_id": message_id,
                "confirmation_id": cid,
                "decision": decision,
            },
            conversation_id=conversation_id,
        )
        return ConfirmationOutcome(id=cid, decision=decision)

    def resolve(
        self,
        confirmation_id: str,
        decision: str,
        *,
        conversation_id: str | None = None,
    ) -> bool:
        """用户回应：唤醒等待中的一次确认。

        :param conversation_id: 提供时校验归属（跨会话/跨租户 → False）。
        :returns: True=已唤醒；False=未知 / 已解决 / 不属于该会话。
        :raises ValidationFailed: ``decision`` 不是 confirm/cancel（请求畸形）。
        """
        if decision not in VALID_CLIENT_DECISIONS:
            raise ValidationFailed(
                f"invalid decision {decision!r}; expected one of "
                f"{sorted(VALID_CLIENT_DECISIONS)}"
            )
        pending = self._pending.get(confirmation_id)
        if pending is None or pending.future.done():
            return False
        if conversation_id is not None and pending.conversation_id != conversation_id:
            return False
        pending.future.set_result(decision)
        return True

    def cancel_for_conversation(self, conversation_id: str) -> int:
        """把某会话全部挂起的确认按「取消」收束（会话删除 / 关停清理）。

        :returns: 被取消的确认条数。
        """
        count = 0
        for pending in list(self._pending.values()):
            if pending.conversation_id == conversation_id and not pending.future.done():
                pending.future.set_result(CANCEL)
                count += 1
        return count

    def cancel_all(self) -> int:
        """把全部挂起确认按「取消」收束（应用关停兜底，防悬空等待）。"""
        count = 0
        for pending in list(self._pending.values()):
            if not pending.future.done():
                pending.future.set_result(CANCEL)
                count += 1
        return count


__all__ = [
    "CANCEL",
    "CONFIRM",
    "TIMEOUT",
    "DEFAULT_CONFIRMATION_TIMEOUT_S",
    "ConfirmationOutcome",
    "ConfirmationRegistry",
]
