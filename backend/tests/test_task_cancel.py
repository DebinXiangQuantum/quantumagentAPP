"""运行中任务取消：调度器停止步骤，worker 终止真实子进程。"""

from __future__ import annotations

import asyncio

import httpx

from qap.compute.node_worker import create_worker_app
from qap.core.config import HardwareConfig, HardwareNodeConfig, SchedulerConfig
from qap.core.ids import IdGenerator
from qap.domain.models import Task
from qap.events.bus import EventBus
from qap.hardware.allocator import Allocator
from qap.hardware.registry import build_node_registry
from qap.orchestrator.code_runner import CodeDispatchRunner
from qap.orchestrator.dag import StepSpec, build_steps
from qap.orchestrator.scheduler import Scheduler


class _BlockingClient:
    """模拟持续运行的节点请求，并记录取消是否传到 worker。"""

    def __init__(self) -> None:
        self.started = asyncio.Event()
        self.cancelled: list[str] = []

    async def execute(self, code: str, **kwargs) -> dict:
        self.started.set()
        await asyncio.Event().wait()
        raise AssertionError("unreachable")

    async def cancel(self, execution_id: str, **kwargs) -> bool:
        self.cancelled.append(execution_id)
        return True


async def test_scheduler_cancel_stops_running_step_and_notifies_worker() -> None:
    registry = build_node_registry(
        HardwareConfig(
            provider="simulated",
            simulated=True,
            tick_seconds=60.0,
            nodes=[
                HardwareNodeConfig(
                    id="cpu-node-0",
                    kind="cpu",
                    name="CPU",
                    model="test",
                    capacity=1,
                    exec_url="http://worker",
                )
            ],
        )
    )
    bus = EventBus()
    blocking = _BlockingClient()
    scheduler = Scheduler(
        SchedulerConfig(
            max_parallel_steps=1,
            step_timeout_seconds=60.0,
            retry_failed_steps=False,
        ),
        Allocator(registry, bus),
        bus,
        runner=CodeDispatchRunner(
            registry,
            lambda step: _fallback(step),
            client_factory=lambda _url: blocking,
        ),
        poll_interval=0.01,
    )
    task = Task(
        id="t-1",
        conversation_id="c-1",
        tenant_id="demo",
        name="stuck",
        steps=build_steps(
            [StepSpec(name="long", kind="classical", node_id="cpu-node-0", code="while True: pass")],
            IdGenerator(),
        ),
        created_at="2026-10-30T00:00:00Z",
    )
    _ = scheduler.submit(task, agent_id="orchestrator")
    await asyncio.wait_for(blocking.started.wait(), timeout=2)

    cancelled = await asyncio.wait_for(
        scheduler.cancel_task("t-1", "demo"), timeout=2
    )

    assert cancelled is not None
    assert cancelled.status == "cancelled"
    assert cancelled.steps[0].status == "cancelled"
    assert blocking.cancelled == [cancelled.steps[0].id]
    assert scheduler.active_task("t-1", "demo") is None


async def test_worker_cancel_kills_running_process_group() -> None:
    app = create_worker_app(node_name="cpu-test")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://worker"
    ) as http:
        running = asyncio.create_task(
            http.post(
                "/execute",
                json={
                    "execution_id": "s-1",
                    "code": "import time; time.sleep(30)",
                    "timeout_s": 60,
                    "packages": [],
                },
            )
        )
        await asyncio.sleep(0.2)
        response = await http.post("/execute/s-1/cancel")
        result = await asyncio.wait_for(running, timeout=3)

    assert response.status_code == 200
    assert response.json()["cancelled"] is True
    assert result.status_code == 200
    assert result.json()["cancelled"] is True
    assert result.json()["exit_code"] != 0


async def _fallback(step) -> str:
    return "fallback"
