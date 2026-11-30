"""GPU worker 访问密钥与任务直连行为。"""

from __future__ import annotations

import asyncio

import httpx

from qap.compute.node_worker import create_worker_app
from qap.compute.worker_client import NodeWorkerClient
from qap.core.config import HardwareConfig, HardwareNodeConfig, SchedulerConfig
from qap.core.ids import IdGenerator
from qap.domain.models import Task
from qap.events.bus import EventBus
from qap.hardware.allocator import Allocator
from qap.hardware.registry import build_node_registry
from qap.orchestrator.code_runner import CodeDispatchRunner
from qap.orchestrator.dag import StepSpec, build_steps
from qap.orchestrator.scheduler import Scheduler


def _config() -> HardwareConfig:
    return HardwareConfig(
        provider="simulated",
        simulated=True,
        tick_seconds=60.0,
        nodes=[
            HardwareNodeConfig(
                id="gpu-a100-0",
                kind="gpu",
                name="A100 #0",
                model="NVIDIA A100",
                capacity=1,
                vram_total_gb=80.0,
                exec_url="http://gpu-node",
            )
        ],
    )


class _ClientAdapter:
    """把带认证的 ASGI HttpClient 适配为 CodeDispatchRunner 客户端工厂。"""

    def __init__(self, http: httpx.AsyncClient) -> None:
        self._inner = NodeWorkerClient(http)

    async def execute(self, code: str, **kwargs) -> dict:
        return await self._inner.execute(code, **kwargs)


async def test_worker_rejects_missing_or_wrong_gpu_credential() -> None:
    app = create_worker_app(
        node_name="gpu-a100-0", auth_token="gpu-secret", auth_user="zhenyusen"
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://gpu-node"
    ) as http:
        missing = await http.post("/execute", json={"code": "print('x')", "timeout_s": 5})
        wrong = await http.post(
            "/execute",
            json={"code": "print('x')", "timeout_s": 5},
            headers={"X-QAP-GPU-Credential": "wrong"},
        )
        wrong_user = await http.post(
            "/execute",
            json={"code": "print('x')", "timeout_s": 5},
            headers={
                "X-QAP-GPU-Credential": "gpu-secret",
                "X-QAP-GPU-User": "someone-else",
            },
        )
        ok = await http.post(
            "/execute",
            json={"code": "print('x')", "timeout_s": 5},
            headers={
                "X-QAP-GPU-Credential": "gpu-secret",
                "X-QAP-GPU-User": "zhenyusen",
            },
        )
    assert missing.status_code == 401
    assert wrong.status_code == 401
    assert wrong_user.status_code == 401
    assert ok.status_code == 200
    assert ok.json()["exit_code"] == 0


async def test_gpu_step_uses_existing_key_channel_without_prompt() -> None:
    registry = build_node_registry(_config())
    bus = EventBus()
    allocator = Allocator(registry, bus)
    sub = bus.subscribe("c-1")
    # 初始部署形态：GPU 主机经预先配置的 SSH 反向隧道暴露 worker，
    # worker 不面向网页用户单独索要账号密码。
    app = create_worker_app(node_name="gpu-a100-0")

    def factory(url: str):
        transport = httpx.ASGITransport(app=app)
        return _ClientAdapter(httpx.AsyncClient(transport=transport, base_url=url))

    scheduler = Scheduler(
        SchedulerConfig(
            max_parallel_steps=1,
            step_timeout_seconds=10.0,
            retry_failed_steps=False,
        ),
        allocator,
        bus,
        runner=CodeDispatchRunner(
            registry,
            lambda step: _fallback(step),
            client_factory=factory,
        ),
        poll_interval=0.01,
    )
    task = Task(
        id="t-1",
        conversation_id="c-1",
        tenant_id="demo",
        name="gpu-auth",
        steps=build_steps(
            [StepSpec(name="gpu-code", kind="classical", node_id="gpu-a100-0", code="print('gpu-ok')")],
            IdGenerator(),
        ),
        created_at="2026-10-30T00:00:00Z",
    )
    done = await asyncio.wait_for(scheduler.submit(task, agent_id="orchestrator"), timeout=3)
    assert done.status == "succeeded"
    assert "gpu-ok" in done.steps[0].workload["result"]["stdout"]
    assert task.gpu_credential_pending == []
    assert done.steps[0].node_id == "gpu-a100-0"
    assert all(
        event.name != "gpu.credential_required"
        for event in (sub.queue.get_nowait() for _ in range(sub.queue.qsize()))
    )
    bus.unsubscribe(sub)


async def _fallback(step) -> str:
    return "fallback"
