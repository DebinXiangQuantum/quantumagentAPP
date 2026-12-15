"""v1.22 卡片收敛：重复请求同一分子结果时，去重分子结构卡片 + 补回计算结果卡片。

背景（真实对话 c-22 观察）：同一句「计算 LiH 的基态能量」连发 7 次——
- 真去调 chemflow_run_molecule 的消息每次都把**同一张 LiH 结构卡片**重复贴一遍；
- 模型凭历史直接复述的那次**没有任何卡片**（计算结果报告没了）。
这里验证 Runtime 收束时的确定性收敛：
1. 历史里已出现过的同签名 molecule 卡片不再重复；
2. 无 result 卡片但正文引用了历史 run_id → 补挂历史 result / code 卡片（新 id）。
"""

from __future__ import annotations

from qap.agents.runtime import AgentRuntime
from qap.domain.models import Artifact, Message
from tests.scripted_provider import ScriptedTestProvider
from tests.test_runtime import Rig

MOL_XYZ = "2\nLiH\nLi 0 0 0\nH 0 0 1.6"
RUN_ID = "lih_n5e2"


def _molecule(aid: str = "a-901") -> Artifact:
    return Artifact(
        id=aid,
        type="molecule",
        title="LiH",
        payload={
            "format": "xyz",
            "content": MOL_XYZ,
            "label": "LiH",
            "energy_hartree": -7.882096599901068,
            "run_id": RUN_ID,
        },
    )


def _result(aid: str = "a-902") -> Artifact:
    return Artifact(
        id=aid,
        type="result",
        title="LiH 计算结果",
        payload={
            "label": "LiH 计算结果",
            "kind": "chemflow",
            "status": "cached",
            "energy_hartree": -7.882096599901068,
            "metrics": [{"label": "VQE 能量", "value": "-7.882097", "unit": "Ha"}],
            "notes": [],
            "lines": [],
            "run_id": RUN_ID,
        },
    )


def _code(aid: str = "a-903") -> Artifact:
    return Artifact(
        id=aid,
        type="code",
        title="LiH · PySCF 复现脚本",
        payload={
            "label": "LiH · PySCF 复现脚本",
            "language": "python",
            "code": "print('LiH')",
            "caption": "",
            "run_id": RUN_ID,
        },
    )


def _rig(script: list[list[tuple]]) -> Rig:
    rig = Rig()
    rig.provider = ScriptedTestProvider({"algorithm-designer": script})
    rig.runtime = AgentRuntime(
        rig.plugins, lambda ref: rig.provider, rig.tools, rig.bus
    )
    return rig


def _seed_prior(rig: Rig, conversation, artifacts: list[Artifact]) -> Message:
    # 让 idgen 跳过历史已用 id，后续新卡片的 a-* 不会与历史 id 撞车
    rig.idgen.seed([a.id for a in artifacts])
    prior = Message(
        id=rig.idgen.next("m"),
        conversation_id=conversation.id,
        role="assistant",
        content="上一次的结果。",
        agent_id=conversation.agent_id,
        artifacts=artifacts,
        created_at="2026-12-15T07:50:00Z",
    )
    rig.messages.add(prior)
    return prior


class TestCardCarryover:
    async def test_duplicate_molecule_card_dropped_result_and_code_kept(self) -> None:
        """真调工具再算一遍 → 同签名 molecule 卡片被去重，result/code 保留。"""
        rig = _rig(
            [
                [
                    ("tool", "emit_artifact", {"artifact": {
                        "type": "molecule", "title": "LiH",
                        "payload": {
                            "format": "xyz", "content": MOL_XYZ, "label": "LiH",
                            "energy_hartree": -7.882096599901068, "run_id": RUN_ID,
                        },
                    }}),
                    ("tool", "emit_artifact", {"artifact": {
                        "type": "result", "title": "LiH 计算结果",
                        "payload": {
                            "label": "LiH 计算结果", "kind": "chemflow", "status": "cached",
                            "energy_hartree": -7.882096599901068, "metrics": [],
                            "notes": [], "lines": [], "run_id": RUN_ID,
                        },
                    }}),
                    ("tool", "emit_artifact", {"artifact": {
                        "type": "code", "title": "LiH · PySCF 复现脚本",
                        "payload": {
                            "label": "LiH · PySCF 复现脚本", "language": "python",
                            "code": "print('LiH')", "caption": "", "run_id": RUN_ID,
                        },
                    }}),
                ],
                [("text", "结果同上，已复用缓存。")],
            ]
        )
        conversation = rig.new_conversation("algorithm-designer")
        _seed_prior(rig, conversation, [_molecule(), _result(), _code()])

        assistant = await rig.chat(conversation, "再算一次 LiH 的基态能量")

        types = [a.type for a in assistant.artifacts]
        assert types == ["result", "code"]  # 分子结构卡片不再重复
        assert all(a.id not in {"a-901", "a-902", "a-903"} for a in assistant.artifacts)

    async def test_missing_result_card_restored_from_history_run_id(self) -> None:
        """模型没调工具、正文引用了 run → 补挂历史 result / code 卡片（新 id）。"""
        rig = _rig([ [("text", "LiH 基态能量见 http://x/#/trajectories?run=lih_n5e2 的结果。")] ])
        conversation = rig.new_conversation("algorithm-designer")
        _seed_prior(rig, conversation, [_molecule(), _result(), _code()])

        sub = rig.bus.subscribe(conversation.id)
        assistant = await rig.chat(conversation, "计算 LiH 的基态能量")
        events = []
        while not sub.queue.empty():
            events.append(sub.queue.get_nowait())
        rig.bus.unsubscribe(sub)

        assert [a.type for a in assistant.artifacts] == ["result", "code"]
        assert all(a.id not in {"a-901", "a-902", "a-903"} for a in assistant.artifacts)
        assert assistant.artifacts[0].payload["run_id"] == RUN_ID
        # message.completed 也必须带上补回的卡片（前端无需刷新就能看到）
        completed = next(e for e in events if e.name == "message.completed")
        assert [a["type"] for a in completed.data["artifacts"]] == ["result", "code"]

    async def test_no_run_reference_means_no_restore(self) -> None:
        """正文没有引用任何 run → 不猜、不补卡片。"""
        rig = _rig([ [("text", "你好，我在。")] ])
        conversation = rig.new_conversation("algorithm-designer")
        _seed_prior(rig, conversation, [_molecule(), _result(), _code()])
        assistant = await rig.chat(conversation, "你好")
        assert assistant.artifacts == []

    async def test_first_molecule_card_is_kept(self) -> None:
        """对话里第一次出现的 molecule 卡片不去重。"""
        rig = _rig(
            [
                [
                    ("tool", "emit_artifact", {"artifact": {
                        "type": "molecule", "title": "LiH",
                        "payload": {
                            "format": "xyz", "content": MOL_XYZ, "label": "LiH",
                            "energy_hartree": -7.882096599901068, "run_id": RUN_ID,
                        },
                    }}),
                ],
                [("text", "结构已给出。")],
            ]
        )
        conversation = rig.new_conversation("algorithm-designer")
        assistant = await rig.chat(conversation, "LiH 长什么样")
        assert [a.type for a in assistant.artifacts] == ["molecule"]
