"""v1.19 Message.status：202 占位消息为 running，运行结束落库才 completed。

背景：POST messages 会先落一条空 assistant 占位消息。前端流式兜底轮询若把
「消息已存在」当作「已完成」，会在模型仍思考时清空流式缓冲（界面卡住不更新）。
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator

import pytest

from qap.agents.providers.base import CompletionRequest, ProviderEvent
from tests.test_api_integration import DEMO_HEADERS, ClientBundle, make_test_config


@pytest.fixture()
async def bundle() -> AsyncIterator[ClientBundle]:
    """使用全量 API 和脚本提供方，测试结束时释放后台任务。"""
    instance = ClientBundle(make_test_config())
    yield instance
    await instance.app.state.qap.shutdown()
    await instance.http.aclose()


class TestMessageStatus:
    async def test_assistant_running_then_completed(
        self, bundle: ClientBundle, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """在提供方工作期间和完成后各观察一次，独立于事件循环调度速度。"""
        started = asyncio.Event()
        release = asyncio.Event()
        provider = bundle.state.providers["default"]
        stream = provider.stream

        async def held_stream(request: CompletionRequest) -> AsyncIterator[ProviderEvent]:
            """首个事件等到状态读取后再发出，随后原样转发测试提供方事件。"""
            started.set()
            await release.wait()
            async for event in stream(request):
                yield event

        monkeypatch.setattr(provider, "stream", held_stream)
        conv = (
            await bundle.http.post("/api/v1/conversations", json={}, headers=DEMO_HEADERS)
        ).json()
        posted = await bundle.http.post(
            f"/api/v1/conversations/{conv['id']}/messages",
            json={"content": "帮我设计一个 VQE 方案"},
            headers=DEMO_HEADERS,
        )
        assert posted.status_code == 202
        mid = posted.json()["message_id"]

        try:
            await asyncio.wait_for(started.wait(), timeout=5)
            detail = (
                await bundle.http.get(f"/api/v1/conversations/{conv['id']}", headers=DEMO_HEADERS)
            ).json()
            msg = next(m for m in detail["messages"] if m["id"] == mid)
            # 202 预创建的占位消息：仍在运行（内存版 store 按引用共享，content 可能已累积）
            assert msg["status"] == "running"
        finally:
            release.set()

        # 等运行结束（轮询 REST，避免固定 sleep 的时序脆弱）
        for _ in range(200):
            detail = (
                await bundle.http.get(
                    f"/api/v1/conversations/{conv['id']}", headers=DEMO_HEADERS
                )
            ).json()
            msg = next(m for m in detail["messages"] if m["id"] == mid)
            if msg["status"] == "completed":
                break
            await asyncio.sleep(0.05)
        assert msg["status"] == "completed"
        assert msg["reasoning"] or msg["content"] or msg["artifacts"]
