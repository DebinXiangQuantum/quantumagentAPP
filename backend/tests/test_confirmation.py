"""v1.20 人在回路确认闸门：request_confirmation 工具 → SSE → 用户确认/取消 → 续跑/停止。"""

from __future__ import annotations

import asyncio
import json

import pytest

from qap.agents.confirmations import ConfirmationRegistry
from qap.agents.runtime import AgentRuntime
from qap.core.errors import ValidationFailed
from tests.scripted_provider import ScriptedTestProvider
from tests.test_api_integration import (
    DEMO_HEADERS,
    OTHER_HEADERS,
    ClientBundle,
    make_test_config,
)
from tests.test_runtime import Rig


def _wire_registry(rig: Rig, *, timeout_s: float = 5.0) -> ConfirmationRegistry:
    """把确认闸门接到 Rig 的 PlatformTools 上（Rig 缺省未注入）。"""
    registry = ConfirmationRegistry(rig.bus, rig.idgen, timeout_s=timeout_s)
    rig.tools._confirmations = registry  # noqa: SLF001 - 测试装配
    return registry


async def _await_pending(registry: ConfirmationRegistry, *, tries: int = 300) -> str:
    """轮询等待出现一条挂起的确认请求，返回其 id。"""
    for _ in range(tries):
        ids = registry.pending_ids()
        if ids:
            return ids[0]
        await asyncio.sleep(0.01)
    raise AssertionError("no pending confirmation appeared")


class TestConfirmationRegistry:
    async def test_request_publishes_and_resolve_wakes_waiter(self) -> None:
        rig = Rig()
        registry = ConfirmationRegistry(rig.bus, rig.idgen, timeout_s=5)
        sub = rig.bus.subscribe("c-x")
        task = asyncio.create_task(
            registry.request(
                conversation_id="c-x", message_id="m-1",
                question="确认开始计算吗？", summary="H2 / sto-3g",
            )
        )
        cf_id = await _await_pending(registry)
        requested = sub.queue.get_nowait()
        assert requested.name == "confirmation.requested"
        assert requested.data["confirmation_id"] == cf_id
        assert requested.data["question"] == "确认开始计算吗？"
        assert requested.data["summary"] == "H2 / sto-3g"
        assert requested.data["expires_in_seconds"] == 5

        # 归属不匹配 / 未知 id → False（不唤醒）
        assert registry.resolve(cf_id, "confirm", conversation_id="other") is False
        assert registry.resolve("cf-999", "confirm") is False
        assert registry.resolve(cf_id, "confirm", conversation_id="c-x") is True

        outcome = await asyncio.wait_for(task, 2)
        assert outcome.id == cf_id and outcome.decision == "confirm"
        assert outcome.confirmed is True
        resolved = sub.queue.get_nowait()
        assert resolved.name == "confirmation.resolved"
        assert resolved.data["decision"] == "confirm"
        assert registry.pending_ids() == []

    async def test_timeout_resolves_as_timeout(self) -> None:
        rig = Rig()
        registry = ConfirmationRegistry(rig.bus, rig.idgen, timeout_s=0.05)
        outcome = await registry.request(
            conversation_id="c-x", message_id="m-1", question="确认？"
        )
        assert outcome.decision == "timeout"
        assert outcome.confirmed is False
        assert registry.pending_ids() == []

    def test_bad_inputs_rejected(self) -> None:
        rig = Rig()
        registry = ConfirmationRegistry(rig.bus, rig.idgen, timeout_s=1)
        with pytest.raises(ValidationFailed):
            registry.resolve("cf-1", "maybe")  # 非 confirm/cancel
        with pytest.raises(ValidationFailed):
            asyncio.run(registry.request(conversation_id="c", message_id="m", question="   "))

    async def test_cancel_for_conversation_wakes_pending_as_cancel(self) -> None:
        rig = Rig()
        registry = ConfirmationRegistry(rig.bus, rig.idgen, timeout_s=5)
        task = asyncio.create_task(
            registry.request(conversation_id="c-x", message_id="m-1", question="确认？")
        )
        await _await_pending(registry)
        assert registry.cancel_for_conversation("c-x") == 1
        outcome = await asyncio.wait_for(task, 2)
        assert outcome.decision == "cancel"


class TestRequestConfirmationTool:
    async def test_confirm_continues_the_tool_loop(self) -> None:
        rig = Rig()
        registry = _wire_registry(rig)
        rig.provider = ScriptedTestProvider(
            {
                "algorithm-designer": [
                    [
                        ("thought", "先展示计划，问用户是否确认。"),
                        ("tool", "request_confirmation", {
                            "question": "确认开始计算 H2 吗？",
                            "summary": "H2 / sto-3g",
                        }),
                    ],
                    [("text", "已确认，开始计算。")],
                ]
            }
        )
        rig.runtime = AgentRuntime(
            rig.plugins, lambda ref: rig.provider, rig.tools, rig.bus
        )
        conversation = rig.new_conversation("algorithm-designer")
        task = asyncio.create_task(rig.chat(conversation, "帮我算 H2 的能量"))
        cf_id = await _await_pending(registry)
        assert registry.resolve(cf_id, "confirm") is True
        assistant = await asyncio.wait_for(task, 5)

        assert "已确认，开始计算。" in assistant.content
        tool_steps = [s for s in assistant.steps if s.kind == "tool"]
        assert tool_steps[-1].tool == "request_confirmation"
        assert tool_steps[-1].status == "completed"
        assert json.loads(tool_steps[-1].result)["decision"] == "confirm"
        # 确认后进入下一轮（模型被再次调用）
        assert len(rig.provider.request_log) == 2

    async def test_cancel_stops_the_loop_without_another_model_turn(self) -> None:
        rig = Rig()
        registry = _wire_registry(rig)
        rig.provider = ScriptedTestProvider(
            {
                "algorithm-designer": [
                    [
                        ("thought", "先展示计划。"),
                        ("tool", "request_confirmation", {"question": "确认开始计算吗？"}),
                    ],
                    [("text", "不应出现：已确认，开始计算。")],
                ]
            }
        )
        rig.runtime = AgentRuntime(
            rig.plugins, lambda ref: rig.provider, rig.tools, rig.bus
        )
        conversation = rig.new_conversation("algorithm-designer")
        task = asyncio.create_task(rig.chat(conversation, "帮我算 H2 的能量"))
        cf_id = await _await_pending(registry)
        assert registry.resolve(cf_id, "cancel") is True
        assistant = await asyncio.wait_for(task, 5)

        assert "取消" in assistant.content
        assert "不应出现" not in assistant.content
        assert len(rig.provider.request_log) == 1  # 不再进入下一轮
        tool_steps = [s for s in assistant.steps if s.kind == "tool"]
        assert json.loads(tool_steps[-1].result)["decision"] == "cancel"

    async def test_timeout_also_stops_the_loop(self) -> None:
        rig = Rig()
        _wire_registry(rig, timeout_s=0.05)
        rig.provider = ScriptedTestProvider(
            {
                "algorithm-designer": [
                    [("tool", "request_confirmation", {"question": "确认？"})],
                    [("text", "不应出现")],
                ]
            }
        )
        rig.runtime = AgentRuntime(
            rig.plugins, lambda ref: rig.provider, rig.tools, rig.bus
        )
        conversation = rig.new_conversation("algorithm-designer")
        assistant = await asyncio.wait_for(rig.chat(conversation, "算一下"), 5)
        assert "取消" in assistant.content
        assert len(rig.provider.request_log) == 1

    async def test_subagent_cancel_propagates_and_stops_parent(self) -> None:
        """子专家的确认闸门被取消 → 取消信号回传父运行，父循环也立即终止。"""
        rig = Rig()
        registry = _wire_registry(rig)
        rig.provider = ScriptedTestProvider(
            {
                "orchestrator": [
                    [("tool", "dispatch_agent", {
                        "agent_id": "algorithm-designer",
                        "instruction": "算 H2 的能量",
                    })],
                    [("text", "不应出现：父运行继续")],
                ],
                "algorithm-designer": [
                    [("tool", "request_confirmation", {"question": "确认？"})],
                    [("text", "不应出现：子运行继续")],
                ],
            }
        )
        rig.runtime = AgentRuntime(
            rig.plugins, lambda ref: rig.provider, rig.tools, rig.bus
        )
        rig.tools.bind_dispatcher(rig.runtime.run_subagent)
        conversation = rig.new_conversation("orchestrator")
        task = asyncio.create_task(rig.chat(conversation, "帮我算 H2 的能量"))
        cf_id = await _await_pending(registry)
        assert registry.resolve(cf_id, "cancel") is True
        assistant = await asyncio.wait_for(task, 5)
        assert "取消" in assistant.content
        assert "不应出现" not in assistant.content

    async def test_tool_reports_unavailable_when_no_registry(self) -> None:
        rig = Rig()  # 未注入 confirmations
        rig.provider = ScriptedTestProvider(
            {"algorithm-designer": [[("tool", "request_confirmation", {"question": "确认？"})]]}
        )
        rig.runtime = AgentRuntime(
            rig.plugins, lambda ref: rig.provider, rig.tools, rig.bus
        )
        conversation = rig.new_conversation("algorithm-designer")
        assistant = await asyncio.wait_for(rig.chat(conversation, "算一下"), 5)
        tool_steps = [s for s in assistant.steps if s.kind == "tool"]
        assert json.loads(tool_steps[-1].result)["error"] == "confirmation_unavailable"


@pytest.fixture()
async def bundle(monkeypatch: pytest.MonkeyPatch) -> ClientBundle:
    monkeypatch.setenv("QAP_SIM_STEP_SECONDS", "0.1")
    instance = ClientBundle(make_test_config())
    yield instance
    await instance.app.state.qap.shutdown()
    await instance.http.aclose()


async def _wait_confirmation_requested(bundle: ClientBundle, cid: str, sub) -> str:
    """从会话 SSE 订阅队列里等到 confirmation.requested，返回 confirmation_id。"""
    for _ in range(500):
        while not sub.queue.empty():
            event = sub.queue.get_nowait()
            if event.name == "confirmation.requested":
                return event.data["confirmation_id"]
        await asyncio.sleep(0.01)
    raise AssertionError("confirmation.requested never arrived")


class TestConfirmationApi:
    async def test_confirm_over_http_resumes_and_completes(self, bundle: ClientBundle) -> None:
        bundle.state.providers["default"] = ScriptedTestProvider(
            {
                "orchestrator": [
                    [
                        ("thought", "先给方案，等用户确认。"),
                        ("tool", "request_confirmation", {
                            "question": "确认开始计算 H2 吗？", "summary": "H2 / sto-3g",
                        }),
                    ],
                    [("text", "已确认，开始计算。")],
                ]
            }
        )
        conv = (
            await bundle.http.post("/api/v1/conversations", json={}, headers=DEMO_HEADERS)
        ).json()
        cid = conv["id"]
        sub = bundle.state.events.subscribe(cid)
        posted = await bundle.http.post(
            f"/api/v1/conversations/{cid}/messages",
            json={"content": "帮我算 H2 的能量"},
            headers=DEMO_HEADERS,
        )
        assert posted.status_code == 202
        mid = posted.json()["message_id"]
        cf_id = await _wait_confirmation_requested(bundle, cid, sub)

        url = f"/api/v1/conversations/{cid}/confirmations/{cf_id}"
        # 跨租户 → 404（与不存在同语义）
        r = await bundle.http.post(url, json={"decision": "confirm"}, headers=OTHER_HEADERS)
        assert r.status_code == 404
        # 非法 decision → 422
        r = await bundle.http.post(url, json={"decision": "maybe"}, headers=DEMO_HEADERS)
        assert r.status_code == 422
        # 确认 → 200
        r = await bundle.http.post(url, json={"decision": "confirm"}, headers=DEMO_HEADERS)
        assert r.status_code == 200
        assert r.json()["decision"] == "confirm"
        # 重复提交 → 404（已解决）
        r2 = await bundle.http.post(url, json={"decision": "confirm"}, headers=DEMO_HEADERS)
        assert r2.status_code == 404

        # 确认后运行继续并落库
        detail: dict = {}
        msg = None
        for _ in range(300):
            detail = (
                await bundle.http.get(f"/api/v1/conversations/{cid}", headers=DEMO_HEADERS)
            ).json()
            msg = next(m for m in detail["messages"] if m["id"] == mid)
            if msg["status"] == "completed":
                break
            await asyncio.sleep(0.01)
        assert msg is not None and msg["status"] == "completed"
        assert "已确认，开始计算。" in msg["content"]
        assert any(s["tool"] == "request_confirmation" for s in msg["steps"])

    async def test_unknown_confirmation_id_404(self, bundle: ClientBundle) -> None:
        conv = (
            await bundle.http.post("/api/v1/conversations", json={}, headers=DEMO_HEADERS)
        ).json()
        r = await bundle.http.post(
            f"/api/v1/conversations/{conv['id']}/confirmations/cf-999",
            json={"decision": "confirm"},
            headers=DEMO_HEADERS,
        )
        assert r.status_code == 404
