"""GPU 计算节点的按需凭据协议。

GPU 凭据与模型渠道密钥完全独立：只有代码步实际选择 GPU 节点时才触发。
异常只携带节点定位信息，不携带用户输入的凭据；凭据存放于 Task 私有
运行时字段，不进入 Pydantic 序列化、消息、事件或持久化数据库。
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class GpuCredential:
    """用户为某台 GPU 输入的账号与密码/访问密钥（仅进程内存）。"""

    username: str
    password: str


class GpuCredentialRequired(RuntimeError):
    """当前 GPU 步缺少可用凭据，调度器应暂停该步并请求用户输入。"""

    def __init__(
        self,
        node_id: str,
        *,
        node_name: str | None = None,
        reason: str = "GPU connection requires credentials",
    ) -> None:
        super().__init__(reason)
        self.node_id = node_id
        self.node_name = node_name or node_id
        self.reason = reason


class GpuCredentialRejected(RuntimeError):
    """GPU worker 拒绝本次凭据（例如 HTTP 401）。"""

    def __init__(self, message: str = "GPU worker rejected the credential") -> None:
        super().__init__(message)


__all__ = ["GpuCredential", "GpuCredentialRequired", "GpuCredentialRejected"]
