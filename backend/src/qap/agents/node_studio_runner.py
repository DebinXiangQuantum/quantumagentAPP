"""分子画板 → 计算节点分发执行器（node worker /execute/stream）。

画板代码不再在后端本机沙箱执行，而是作为一次计算节点作业分发到
`cpu-node-0` 的 node worker，使用节点自己的 Python（含预装 QCL）运行；
stdout/stderr 增量经 NDJSON 实时回传，取消时按 execution_id 终止节点进程组。
"""

from __future__ import annotations

import asyncio
from typing import Callable
from uuid import uuid4

from qap.compute.worker_client import NodeWorkerClient
from qap.core.errors import QapError


class NodeStudioRunner:
    """与 StudioRunner 同契约的节点分发执行器。"""

    def __init__(
        self,
        exec_url: str,
        *,
        timeout_s: float = 120.0,
        max_output_chars: int = 200000,
        memory_mib: int = 6144,
        node_name: str = "cpu-node-0",
    ) -> None:
        self.exec_url = exec_url
        self.timeout_s = timeout_s
        self.max_output_chars = max_output_chars
        self.memory_mib = memory_mib
        self.node_name = node_name
        self.client = NodeWorkerClient(base_url=exec_url)

    async def available(self) -> bool:
        try:
            health = await self.client.health()
            return health.get("status") == "ok"
        except Exception:
            return False

    async def run(
        self,
        code: str,
        on_output: Callable[[str, str], None] | None = None,
    ) -> dict:
        """分发到计算节点，回传与 StudioRunner 同形状的结果字典。"""
        execution_id = uuid4().hex
        buffers = {"stdout": "", "stderr": ""}
        result: dict | None = None
        try:
            async for event in self.client.execute_stream(
                code,
                timeout_s=self.timeout_s,
                execution_id=execution_id,
                memory_mib=self.memory_mib,
                output_limit_bytes=min(self.max_output_chars, 262144),
            ):
                if event.get("done"):
                    if event.get("error"):
                        raise QapError("studio_node_error", str(event["error"]))
                    result = event.get("result")
                    continue
                name = event.get("stream")
                text = event.get("text")
                if name in buffers and isinstance(text, str):
                    buffers[name] = (buffers[name] + text)[: self.max_output_chars]
                    if on_output:
                        on_output(name, text)
        except asyncio.CancelledError:
            # 取消 HTTP 流不会自动杀死节点子进程，按 execution_id 通知 worker 终止进程组。
            await asyncio.shield(self.client.cancel(execution_id))
            raise
        if not isinstance(result, dict):
            raise QapError("studio_unavailable", "计算节点未返回执行结果。")
        out = (result.get("stdout") or "")[: self.max_output_chars]
        err = (result.get("stderr") or "")[: self.max_output_chars]
        timed_out = bool(result.get("timed_out"))
        cancelled = bool(result.get("cancelled"))
        status = "ok" if result.get("exit_code") == 0 and not timed_out and not cancelled else (
            "timeout" if timed_out else "cancelled" if cancelled else "failed"
        )
        return {
            "status": status,
            "stdout": out,
            "stderr": err,
            "elapsed_s": round(float(result.get("duration_ms") or 0) / 1000.0, 3),
            "images": result.get("images") or [],
            "node": self.node_name,
            "peak_rss_mb": result.get("peak_rss_mb"),
        }
