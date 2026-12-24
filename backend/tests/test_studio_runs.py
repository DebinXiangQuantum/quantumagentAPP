"""Studio 用户提交的执行请求走独立执行器，不能触发 Agent 的宿主子进程。"""
import asyncio
import threading
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI

from qap.api.errors import qap_error_handler
from qap.api.routers import api_router
from qap.core.errors import QapError


class Gate:
    """在测试内阻塞作业，以可重复地覆盖并发和取消。"""
    def __init__(self):
        self.started = asyncio.Event()
        self.finish = asyncio.Event()
        self.stopped = False
        self.code = ""

    def available(self):
        return True

    async def run(self, code):
        self.code = code
        self.started.set()
        try:
            await self.finish.wait()
        finally:
            self.stopped = True
        return {"status": "ok", "stdout": "out", "stderr": "", "elapsed_s": 0.1, "images": []}




class StreamGate(Gate):
    """在作业结束前输出一行，验证轮询可看到增量日志。"""
    async def run(self, code, on_output=None):
        self.code = code
        self.started.set()
        if on_output:
            on_output('stdout', 'point 1 done\n')
        try:
            await self.finish.wait()
        finally:
            self.stopped = True
        return {"status": "ok", "stdout": "point 1 done\npoint 2 done\n",
                "stderr": "", "elapsed_s": 0.2, "images": []}

BASE = "/api/v1/chemflow/studio/runs"
AUTH = {"Authorization": "Bearer owner"}
OTHER = {"Authorization": "Bearer other"}
CODE = " # intact\nprint('hello')\n"


def make_client(manager):
    """走真实 FastAPI 路由、令牌依赖、异常映射，隔离外部服务。"""
    app = FastAPI()
    app.include_router(api_router)
    app.add_exception_handler(QapError, qap_error_handler)
    app.state.qap = SimpleNamespace(
        studio_runs=manager,
        auth=SimpleNamespace(resolve_token=lambda key: SimpleNamespace(tenant_id=key, user_id=key)),
        tenants=SimpleNamespace(authenticated_context=lambda key: SimpleNamespace(tenant_id=key)),
    )
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://local")


async def test_closed_without_isolated_runtime_and_invalid_inputs():
    async with make_client(None) as c:
        assert (await c.post(BASE, json={"code": CODE})).status_code == 401
        for payload in ({"code": " "}, {"code": "号" * 100000}, {"code": CODE, "python": "/bin/sh"}):
            assert (await c.post(BASE, headers=AUTH, json=payload)).status_code == 422
        assert (await c.post(BASE, headers=AUTH, json={"code": CODE})).status_code == 503


@pytest.mark.parametrize("cancel", [True, False])
async def test_exact_code_private_results_and_stop(cancel):
    from qap.agents.studio_jobs import StudioJobs
    gate = Gate()
    jobs = StudioJobs(gate)
    async with make_client(jobs) as c:
        r = await c.post(BASE, headers=AUTH, json={"code": CODE})
        assert r.status_code == 202
        await asyncio.wait_for(gate.started.wait(), timeout=2)
        assert gate.code == CODE
        url = BASE + "/" + r.json()["run_id"]
        assert (await c.get(url, headers=AUTH)).json()["status"] == "running"
        assert (await c.get(url, headers=OTHER)).status_code == 404
        assert (await c.post(url + "/cancel", headers=OTHER)).status_code == 404
        assert (await c.post(BASE, headers=AUTH, json={"code": CODE})).status_code == 429
        if cancel:
            assert (await c.post(url + "/cancel", headers=AUTH)).json()["status"] == "cancelled"
        else:
            gate.finish.set()
            await asyncio.sleep(0)
        assert gate.stopped
        result = (await c.get(url, headers=AUTH)).json()
        assert result["status"] == ("cancelled" if cancel else "ok")
        assert result["stdout"] == ("" if cancel else "out")
        assert "code" not in result
        assert (await c.post(url + "/cancel", headers=AUTH)).json() == result
    await jobs.close()


async def test_runtime_probe_does_not_block_requests():
    """探测 bwrap 会等待子进程，不能阻塞其他会话的事件循环。"""
    from qap.agents.studio_jobs import StudioJobs

    loop_thread = threading.get_ident()
    probes = []

    def unavailable():
        probes.append(threading.get_ident())
        return False

    async with make_client(StudioJobs(SimpleNamespace(available=unavailable))) as c:
        assert (await c.post(BASE, headers=AUTH, json={"code": CODE})).status_code == 503
    assert probes and loop_thread not in probes


async def test_instant_cancel_and_shutdown():
    from qap.agents.studio_jobs import StudioJobs
    gate = Gate()
    jobs = StudioJobs(gate)
    first = jobs.start("a", CODE)
    assert (await jobs.cancel("a", first["run_id"]))["status"] == "cancelled"
    assert not gate.started.is_set()
    jobs.start("a", CODE)
    await asyncio.wait_for(gate.started.wait(), timeout=2)
    await jobs.close()
    assert gate.stopped


async def test_studio_edit_only_propagates_to_experts_and_stops_at_next_message(monkeypatch):
    """即使模型试图执行，编辑请求也只交付源码。后续正常会话不受影响。"""
    from tests.test_runtime import Rig
    from qap.agents.tools import PlatformTools
    from qap.agents.runtime import AgentRuntime

    source = "import qcl\nmol = qcl.Molecule('H 0 0 0; H 0 0 0.74', 'sto-3g')"
    rig = Rig({
        "orchestrator": [
            [("tool", "dispatch_agent", {"agent_id": "chemflow", "instruction": "编写程序"})],
            [("text", "草稿已就绪")],
        ],
        "chemflow": [
            [("tool", "run_qcl", {"code": source}), ("tool", "submit_task", {})],
            [("tool", "open_molecule_board", {"format": "qcl", "content": source})],
            [("text", "已返回源码")],
        ],
    })
    tools = PlatformTools(rig.idgen, rig.tenants, rig.scheduler, rig.tasks,
                          rig.registry.snapshot, events=rig.bus)
    rig.runtime = AgentRuntime(rig.plugins, lambda _ref: rig.provider, tools, rig.bus)
    tools.bind_dispatcher(rig.runtime.run_subagent)
    invoked = []

    def record(context, args):
        invoked.append(context.agent_id)
        return {"recorded": True}

    monkeypatch.setattr(tools, "_qcl_run", record)
    monkeypatch.setattr(tools, "_submit_task", record)
    conv = rig.new_conversation("orchestrator")
    edited = await rig.chat(conv, "【分子画板 · 仅修改代码】帮我修改氢分子")
    assert not invoked
    assert any(card.type == "code" and card.payload.get("code") == source for card in edited.artifacts)
    await rig.chat(conv, "现在执行代码")
    assert invoked == ["chemflow", "chemflow"]


async def test_running_job_exposes_incremental_stdout():
    from qap.agents.studio_jobs import StudioJobs
    gate = StreamGate()
    async with make_client(StudioJobs(gate)) as c:
        created = await c.post(BASE, headers=AUTH, json={"code": CODE})
        assert created.status_code == 202
        run_id = created.json()["run_id"]
        await asyncio.wait_for(gate.started.wait(), timeout=2)
        for _ in range(50):
            state = (await c.get(BASE + "/" + run_id, headers=AUTH)).json()
            if state["stdout"]:
                break
            await asyncio.sleep(0.01)
        assert state["status"] == "running"
        assert "point 1 done" in state["stdout"]
        gate.finish.set()
        final = (await c.get(BASE + "/" + run_id, headers=AUTH)).json()
        assert final["status"] == "ok"
        assert "point 2 done" in final["stdout"]
