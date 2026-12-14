"""v1.18 message.step：思考与工具调用按时间顺序落成步骤（对话内一条一条显示）。"""

from __future__ import annotations

from qap.agents.runtime import AgentRuntime
from tests.scripted_provider import ScriptedTestProvider
from tests.test_runtime import Rig


class TestMessageSteps:
    async def test_steps_interleave_reasoning_and_tool_calls(self) -> None:
        rig = Rig()
        scripts = {
            "algorithm-designer": [
                [
                    ("thought", "先想一下"),
                    ("thought", "用什么方法。"),
                    ("tool", "query_hardware", {}),
                ],
                [
                    ("thought", "再看节点情况。"),
                    ("tool", "query_hardware", {}),
                ],
                [("text", "完成。")],
            ]
        }
        rig.provider = ScriptedTestProvider(scripts)
        rig.runtime = AgentRuntime(
            rig.plugins, lambda ref: rig.provider, rig.tools, rig.bus
        )
        conversation = rig.new_conversation("algorithm-designer")
        sub = rig.bus.subscribe(conversation.id)
        assistant = await rig.chat(conversation, "测一个分子的能量")
        events = []
        while not sub.queue.empty():
            events.append(sub.queue.get_nowait())
        rig.bus.unsubscribe(sub)

        kinds = [s.kind for s in assistant.steps]
        assert kinds == ["reasoning", "tool", "reasoning", "tool"]
        # 相邻思考增量合并进同一段；遇到工具调用后下一次思考开新段
        assert assistant.steps[0].content == "先想一下用什么方法。"
        assert assistant.steps[1].tool == "query_hardware"
        assert assistant.steps[1].status == "completed"
        assert assistant.steps[1].result  # 工具结果已回填
        assert assistant.steps[2].content == "再看节点情况。"
        assert assistant.steps[3].tool == "query_hardware"

        step_events = [e for e in events if e.name == "message.step"]
        assert step_events
        assert all("seq" in e.data for e in step_events)
        assert {e.data["index"] for e in step_events} == {0, 1, 2, 3}
        # 首次出现顺序即 0 → 1 → 2 → 3
        first_seen = []
        for e in step_events:
            if e.data["index"] not in first_seen:
                first_seen.append(e.data["index"])
        assert first_seen == [0, 1, 2, 3]

        completed = next(e for e in events if e.name == "message.completed")
        assert [s["kind"] for s in completed.data["steps"]] == kinds

    async def test_plain_text_reply_has_no_steps(self) -> None:
        rig = Rig()
        rig.provider = ScriptedTestProvider({"echo": [[("text", "就一句回答")]]})
        rig.runtime = AgentRuntime(
            rig.plugins, lambda ref: rig.provider, rig.tools, rig.bus
        )
        conversation = rig.new_conversation("echo")
        assistant = await rig.chat(conversation, "你好")
        assert assistant.steps == []


class TestSubagentStepsShared:
    async def test_dispatch_subagent_steps_merge_into_main_timeline(self) -> None:
        """dispatch 子专家的思考/工具调用按序并入主消息同一条时间线。"""
        rig = Rig()  # 默认剧本：orchestrator → dispatch algorithm-designer
        rig.tools.bind_dispatcher(rig.runtime.run_subagent)  # Rig 缺省不绑定
        conversation = rig.new_conversation("orchestrator")
        assistant = await rig.chat(conversation, "帮我设计一个 VQE 方案")

        kinds = [s.kind for s in assistant.steps]
        assert kinds[:2] == ["reasoning", "tool"]
        assert assistant.steps[1].tool == "dispatch_agent"
        assert assistant.steps[1].status == "completed"
        tools = [s.tool for s in assistant.steps if s.kind == "tool"]
        # 子专家的工具调用（emit_artifact / submit_task）也进入同一条时间线
        assert "emit_artifact" in tools
        assert "submit_task" in tools
        # 步骤带 agent 归属：主运行 orchestrator，子步骤 algorithm-designer
        agents = {s.agent for s in assistant.steps}
        assert "orchestrator" in agents
        assert "algorithm-designer" in agents
