"""短期画板计算。一个进程内按租户隔离，结果限时限量保留，绝不调用宿主 QclRunner。"""
from __future__ import annotations

import asyncio
import inspect
import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol
from uuid import uuid4

from qap.core.config import ChemFlowConfig
from qap.core.errors import NotFoundError, QapError, QuotaError


class Runner(Protocol):
    """只接受已经隔离的 CPU 作业执行器。"""

    def available(self) -> bool: ...
    async def run(self, code: str) -> dict: ...


@dataclass
class _Job:
    """源码仅由运行中的协程暂存，结束后只持有输出。"""
    owner: str
    result: dict
    task: asyncio.Task | None = None
    finished: float | None = None


class StudioJobs:
    """每个租户同时一个作业；单进程有界，避免响应堆积。"""

    def __init__(self, runner: Runner) -> None:
        self.runner = runner
        self.jobs: dict[str, _Job] = {}
        self._probe_lock = asyncio.Lock()
        run = getattr(runner, 'run', None)
        try:
            self._streaming = 'on_output' in inspect.signature(run).parameters
        except (TypeError, ValueError):
            self._streaming = False

    @classmethod
    def configured(
        cls,
        settings: ChemFlowConfig,
        exec_url: str | None = None,
    ) -> StudioJobs | None:
        """优先分发到计算节点 worker；无节点端点时退回本机隔离沙箱。"""
        if not settings.enabled:
            return None
        endpoint = os.environ.get("QAP_STUDIO_EXEC_URL") or settings.studio_exec_url or exec_url
        if endpoint:
            from qap.agents.node_studio_runner import NodeStudioRunner
            return cls(NodeStudioRunner(
                endpoint,
                timeout_s=settings.qcl_timeout_seconds,
                max_output_chars=settings.max_output_chars,
                memory_mib=settings.studio_memory_mib,
                node_name=settings.studio_node_id,
            ))
        root = os.environ.get("QAP_STUDIO_RUNTIME_ROOT") or settings.studio_runtime_root
        if not root or not Path(root).is_absolute():
            return None
        from qap.agents.studio_runner import StudioRunner
        path = Path(root)
        return cls(StudioRunner(
            path, path / settings.studio_python,
            timeout_s=settings.qcl_timeout_seconds, max_output_chars=settings.max_output_chars,
            bwrap=os.environ.get("QAP_STUDIO_BWRAP") or settings.studio_bwrap,
            memory_mib=settings.studio_memory_mib,
        ))

    def _prune(self) -> None:
        """不驱逐运行中任务；按完成顺序保留最近 15 分钟内至多 16 份结果。"""
        done = sorted((j.finished, key) for key, j in self.jobs.items() if j.finished is not None)
        for index, (finished, key) in enumerate(done):
            if index < len(done) - 16 or time.monotonic() - finished > 900:
                del self.jobs[key]

    async def submit(self, owner: str, code: str) -> dict:
        """串行探测运行环境，避免提交高峰并发启动大量探测进程。"""
        async with self._probe_lock:
            probe = self.runner.available
            ok = await probe() if inspect.iscoroutinefunction(probe) else await asyncio.to_thread(probe)
            if not ok:
                raise QapError("studio_unavailable", "计算节点或隔离运行环境不可用，仍可编辑和预览分子。")
            return self.start(owner, code)

    def start(self, owner: str, code: str) -> dict:
        """不等待执行完成，立刻给客户端返回可取消的任务号。"""
        self._prune()
        active = [j.owner for j in self.jobs.values() if j.finished is None]
        if owner in active or len(active) >= 2:
            raise QuotaError("已有计算运行中，请稍后重试。", retry_after_seconds=3)
        run_id = uuid4().hex
        job = _Job(owner, {"run_id": run_id, "status": "running", "stdout": "", "stderr": ""})
        self.jobs[run_id] = job
        job.task = asyncio.create_task(self._execute(job, code))
        return job.result.copy()

    async def _execute(self, job: _Job, code: str) -> None:
        """取消穿透到子进程；基础设施异常不向客户端泄露宿主路径。"""
        limit = getattr(self.runner, 'max_output_chars', 200000)

        def on_output(stream: str, text: str) -> None:
            previous = job.result.get(stream, '')
            if isinstance(previous, str):
                job.result[stream] = (previous + text)[:limit]

        try:
            result = (await self.runner.run(code, on_output=on_output) if self._streaming
                      else await self.runner.run(code))
            job.result.update(result)
        except asyncio.CancelledError:
            job.result["status"] = "cancelled"
            raise
        except Exception:
            job.result.update(status="failed", stderr="隔离运行环境启动失败，请联系管理员检查配置。")
        finally:
            job.finished = time.monotonic()
            self._prune()

    def _lookup(self, owner: str, run_id: str) -> _Job:
        """隐藏其他用户任务的存在性。"""
        self._prune()
        job = self.jobs.get(run_id)
        if not job or job.owner != owner:
            raise NotFoundError("studio run", run_id)
        return job

    def read(self, owner: str, run_id: str) -> dict:
        """返回该次执行的同一份快照。"""
        return self._lookup(owner, run_id).result.copy()

    async def cancel(self, owner: str, run_id: str) -> dict:
        """等待子进程回收；第一次调度前取消时，协程的 finally 可能不会执行。"""
        job = self._lookup(owner, run_id)
        if job.task and not job.task.done():
            if not job.task.cancelling():
                job.task.cancel()
            await asyncio.shield(asyncio.gather(job.task, return_exceptions=True))
            if job.finished is None:
                job.result["status"] = "cancelled"
                job.finished = time.monotonic()
        return job.result.copy()

    async def close(self) -> None:
        """服务器关闭时等待所有未完成计算终止。"""
        pending = [(j.owner, key) for key, j in self.jobs.items() if j.finished is None]
        await asyncio.gather(*(self.cancel(owner, key) for owner, key in pending))
