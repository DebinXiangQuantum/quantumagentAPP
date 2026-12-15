"""领域 id 生成器。

契约 §4 不变量 4：所有领域 id 前缀固定；会话/消息/步骤/artifact 全局
唯一，任务 id 在租户内唯一（不同用户均可从 `t-1` 起编）——
`c-` 会话、`m-` 消息、`t-` 任务、`s-` 步骤、`a-` artifact。
进程内用全局计数器 + 已用集合保证唯一；SSE 事件 id（`evt-<seq>`）由
EventBus 自持计数器产生（见 events/bus.py），因为其单调性同时被
`?after=` 断线续传依赖，必须与事件序号严格一致。
`run-` 前缀用于一次 Agent 异步运行（POST messages 返回的 run_id）。
"""

from __future__ import annotations

import threading
from typing import Iterable

#: 允许的前缀（含运行/附件/确认前缀）。传入其它前缀视为编程错误，立即抛错。
#: ``cf-``（v1.20）：人在回路确认请求 id（POST confirmations 端点寻址）。
VALID_PREFIXES = frozenset({"c", "m", "t", "s", "a", "run", "att", "cf"})

#: 契约 §4 固定的领域 id 前缀（会话/消息/任务/步骤/artifact）。
#: ``att-``（附件，v1.3）不在不变量 4 的五前缀清单内——附件经
#: AttachmentMeta 挂在 Message 上而非独立领域对象树。
DOMAIN_PREFIXES = frozenset({"c", "m", "t", "s", "a"})


class IdCollisionError(RuntimeError):
    """同一前缀下生成了重复 id——理论上不可能，出现即实现缺陷，fail-fast。"""


class IdGenerator:
    """线程安全的单调 id 生成器。

    设计假设：原型为单进程内存态；跨进程唯一性以接口边界预留（未来可加
    进程随机段）。`next(prefix)` 返回形如 ``c-1``、``c-2`` 的递增 id。
    """

    def __init__(self) -> None:
        self._counters: dict[str, int] = {}
        self._used: set[str] = set()
        self._lock = threading.Lock()

    def next(self, prefix: str) -> str:
        """生成下一个带前缀 id。

        :param prefix: 必须在 :data:`VALID_PREFIXES` 内。
        :raises ValueError: 前缀非法（未知前缀说明调用方写错了契约）。
        :raises IdCollisionError: 生成了重复 id（实现缺陷保护）。
        """
        if prefix not in VALID_PREFIXES:
            raise ValueError(
                f"unknown id prefix {prefix!r}; valid prefixes: {sorted(VALID_PREFIXES)}"
            )
        with self._lock:
            current = self._counters.get(prefix, 0) + 1
            self._counters[prefix] = current
            value = f"{prefix}-{current}"
            if value in self._used:  # pragma: no cover - 防御性断言
                raise IdCollisionError(f"duplicate id generated: {value}")
            self._used.add(value)
            return value

    def seed(self, existing_ids: Iterable[str]) -> None:
        """用已持久化 id 恢复计数器（重启后从历史最大值继续）。

        仅接受 ``<合法前缀>-<非负整数>`` 形状；其它字符串忽略。重复调用
        只前进不后退，且把历史 id 记入已用集合，继续提供碰撞保护。
        """
        with self._lock:
            for existing in existing_ids:
                prefix, separator, suffix = existing.rpartition("-")
                if (
                    not separator
                    or prefix not in VALID_PREFIXES
                    or not suffix.isdigit()
                ):
                    continue
                self._used.add(existing)
                self._counters[prefix] = max(
                    self._counters.get(prefix, 0), int(suffix)
                )
