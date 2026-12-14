"""内存态存储：会话 / 消息 / 任务（原型无数据库，接口边界预留持久化）。

租户隔离语义（契约 §5 的 404 而非 403）：跨租户访问已存在资源一律
"not found"——store 的 ``get`` 都带 ``tenant_id`` 过滤，属他租的资源
与不存在的资源同语义返回 ``NotFoundError``。
"""

from __future__ import annotations

import threading

from qap.core.errors import NotFoundError
from qap.domain.models import Conversation, Message, Task


class ConversationStore:
    """会话表：按创建序保存，list 支持倒序 limit（最新在前）。"""

    def __init__(self) -> None:
        self._items: dict[str, Conversation] = {}

    def add(self, conversation: Conversation) -> Conversation:
        if conversation.id in self._items:
            raise ValueError(f"duplicate conversation id {conversation.id!r}")
        self._items[conversation.id] = conversation
        return conversation

    def get(self, conversation_id: str, tenant_id: str) -> Conversation:
        conversation = self._items.get(conversation_id)
        if conversation is None or conversation.tenant_id != tenant_id:
            # 跨租户与不存在同语义（契约 §5：不得跨租户访问）
            raise NotFoundError("conversation", conversation_id)
        return conversation

    def list_for_tenant(self, tenant_id: str, limit: int = 50) -> list[Conversation]:
        items = [c for c in self._items.values() if c.tenant_id == tenant_id]
        return list(reversed(items[-limit:]))  # 最新在前

    def delete(self, conversation_id: str, tenant_id: str) -> None:
        """删除当前租户的会话；跨租户与不存在同语义（404）。"""
        self.get(conversation_id, tenant_id)
        del self._items[conversation_id]


class MessageStore:
    """消息表：按会话分组保序追加。"""

    def __init__(self) -> None:
        self._by_conversation: dict[str, list[Message]] = {}

    def add(self, message: Message) -> Message:
        self._by_conversation.setdefault(message.conversation_id, []).append(message)
        return message

    def list(self, conversation_id: str) -> list[Message]:
        return list(self._by_conversation.get(conversation_id, []))

    def update(self, message: Message) -> None:
        """就地更新消息（内存版按引用共享，无需额外动作；与 SQLite 版接口对齐）。"""
        return None

    def delete_for_conversation(self, conversation_id: str) -> int:
        """删除会话全部消息并返回条数（会话级联删除）。"""
        return len(self._by_conversation.pop(conversation_id, []))


class TaskStore:
    """任务表：任务 id 在租户内递增，存储键为 (tenant_id, id)。"""

    def __init__(self) -> None:
        self._items: dict[tuple[str, str], Task] = {}
        self._lock = threading.Lock()

    def add(self, task: Task) -> Task:
        key = (task.tenant_id, task.id)
        with self._lock:
            if key in self._items:
                raise ValueError(
                    f"duplicate task id {task.id!r} for tenant {task.tenant_id!r}"
                )
            self._items[key] = task
        return task

    def get(self, task_id: str, tenant_id: str) -> Task:
        task = self._items.get((tenant_id, task_id))
        if task is None:
            raise NotFoundError("task", task_id)
        return task

    def list_for_tenant(self, tenant_id: str, conversation_id: str | None = None) -> list[Task]:
        tasks = [t for (tid, _), t in self._items.items() if tid == tenant_id]
        if conversation_id is not None:
            tasks = [t for t in tasks if t.conversation_id == conversation_id]
        return list(reversed(tasks))

    def next_id(self, tenant_id: str) -> str:
        """返回该租户的下一个任务 id（t-1 为该租户的第一个任务）。"""
        with self._lock:
            highest = 0
            for tid, task_id in self._items:
                if tid != tenant_id:
                    continue
                _, separator, suffix = task_id.rpartition("-")
                if separator and suffix.isdigit():
                    highest = max(highest, int(suffix))
            return f"t-{highest + 1}"

    def delete(self, task_id: str, tenant_id: str) -> None:
        """删除当前租户的一条任务历史（不存在/跨租户 → NotFound）。"""
        with self._lock:
            if (tenant_id, task_id) not in self._items:
                raise NotFoundError("task", task_id)
            del self._items[(tenant_id, task_id)]

    def delete_for_conversation(self, conversation_id: str, tenant_id: str) -> int:
        """删除租户内某会话的全部任务并返回条数（会话级联删除）。"""
        with self._lock:
            keys = [
                (tid, task_id)
                for (tid, task_id), task in self._items.items()
                if tid == tenant_id and task.conversation_id == conversation_id
            ]
            for key in keys:
                del self._items[key]
            return len(keys)
