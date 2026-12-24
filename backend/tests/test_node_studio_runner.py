"""分子画板经计算节点 worker 执行的分发链路测试。"""

from __future__ import annotations

import json

import httpx
import pytest

from qap.agents.node_studio_runner import NodeStudioRunner
from qap.agents.studio_jobs import StudioJobs
from qap.compute.node_worker import create_worker_app
from qap.compute.worker_client import NodeWorkerClient
from qap.core.config import ChemFlowConfig


@pytest.fixture()
async def worker_server():
    app = create_worker_app(node_name="cpu-node-0")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://node"
    ) as http:
        yield http


async def test_execute_stream_returns_incremental_output_and_final_result(worker_server):
    client = NodeWorkerClient(worker_server)
    events = [
        event
        async for event in client.execute_stream(
            "import sys\nprint('hello-studio', flush=True)\nprint('err-studio', file=sys.stderr, flush=True)",
            timeout_s=30,
            execution_id="stream-test",
        )
    ]
    assert any(e.get("stream") == "stdout" and "hello-studio" in e.get("text", "") for e in events)
    assert any(e.get("stream") == "stderr" and "err-studio" in e.get("text", "") for e in events)
    final = events[-1]
    assert final["done"] is True
    assert final["result"]["exit_code"] == 0
    assert "hello-studio" in final["result"]["stdout"]
    assert "err-studio" in final["result"]["stderr"]


async def test_node_studio_runner_normalizes_result(worker_server):
    runner = NodeStudioRunner("http://node", node_name="cpu-node-0")
    runner.client = NodeWorkerClient(worker_server)
    chunks: list[str] = []
    result = await runner.run(
        "print('node-ok', flush=True)", on_output=lambda _stream, text: chunks.append(text)
    )
    assert result["status"] == "ok"
    assert result["node"] == "cpu-node-0"
    assert result["elapsed_s"] > 0
    assert "node-ok" in result["stdout"]
    assert any("node-ok" in chunk for chunk in chunks)


async def test_node_studio_runner_reports_failure(worker_server):
    runner = NodeStudioRunner("http://node", node_name="cpu-node-0")
    runner.client = NodeWorkerClient(worker_server)
    result = await runner.run("raise RuntimeError('node-boom')")
    assert result["status"] == "failed"
    assert "node-boom" in result["stderr"]


async def test_configured_prefers_node_endpoint(monkeypatch):
    monkeypatch.delenv("QAP_STUDIO_EXEC_URL", raising=False)
    cfg = ChemFlowConfig(enabled=True, studio_runtime_root="", studio_node_id="cpu-node-0")
    jobs = StudioJobs.configured(cfg, exec_url="http://127.0.0.1:9002")
    assert isinstance(jobs.runner, NodeStudioRunner)
    assert jobs.runner.exec_url == "http://127.0.0.1:9002"
    assert jobs.runner.node_name == "cpu-node-0"


async def test_execute_stream_captures_pyplot_show(worker_server):
    """画板样例里的 plt.show() 应在节点落盘并随结果回传 PNG。"""
    client = NodeWorkerClient(worker_server)
    events = [
        event
        async for event in client.execute_stream(
            "import matplotlib.pyplot as plt\n"
            "plt.plot([0, 1], [0, 1])\n"
            "plt.show()\n",
            timeout_s=60,
        )
    ]
    result = events[-1]["result"]
    assert result["exit_code"] == 0
    assert result["images"]
    assert result["images"][0]["data"].startswith("iVBOR")
