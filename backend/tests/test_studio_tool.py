"""分子画板联动工具 open_molecule_board 的测试（v1.17）。"""

from __future__ import annotations

import asyncio
import json

import pytest

from qap.agents.tools import PlatformTools, ToolContext
from qap.core.ids import IdGenerator
from qap.events.bus import EventBus


def make_tools(bus: EventBus) -> PlatformTools:
    # 只有 events 参与本工具；其余依赖用占位对象（工具不触碰它们）。
    return PlatformTools(
        IdGenerator(), object(), object(), object(), lambda: [], events=bus,  # type: ignore[arg-type]
    )


def ctx() -> ToolContext:
    return ToolContext(
        conversation_id="c-1", tenant_id="demo", agent_id="orchestrator",
        message_id="m-1", run_key="run-1",
    )


def drain(sub) -> list:
    out = []
    while not sub.queue.empty():
        out.append(sub.queue.get_nowait())
    return out


@pytest.mark.asyncio
async def test_open_molecule_board_publishes_studio_inject() -> None:
    bus = EventBus()
    sub = bus.subscribe("c-1")
    tools = make_tools(bus)
    args = json.dumps({"format": "qcl", "content": "m = qcl.Molecule('O 0 0 0; H 1 0 0', 'sto-3g')",
                       "label": "水分子"})
    result = json.loads(await tools.execute(ctx(), "open_molecule_board", args))
    assert result["ok"] is True
    assert result["format"] == "qcl"
    assert result["delivered"] is True
    events = drain(sub)
    assert len(events) == 1
    evt = events[0]
    assert evt.name == "studio.inject"
    assert evt.data["conversation_id"] == "c-1"
    assert evt.data["message_id"] == "m-1"
    assert evt.data["format"] == "qcl"
    assert "qcl.Molecule" in evt.data["content"]
    assert evt.data["label"] == "水分子"


@pytest.mark.asyncio
async def test_open_molecule_board_rejects_bad_format_and_oversize() -> None:
    tools = make_tools(EventBus())
    bad = json.loads(await tools.execute(ctx(), "open_molecule_board",
                                         json.dumps({"format": "pdf", "content": "x"})))
    assert bad["error"] == "validation_failed"

    big = json.loads(await tools.execute(ctx(), "open_molecule_board",
                                         json.dumps({"format": "xyz", "content": "x" * 200_001})))
    assert big["error"] == "validation_failed"
    assert "too large" in big["message"]

    empty = json.loads(await tools.execute(ctx(), "open_molecule_board",
                                           json.dumps({"format": "xyz", "content": "  "})))
    assert empty["error"] == "validation_failed"

    bad_qcl = json.loads(await tools.execute(ctx(), "open_molecule_board", json.dumps({
        "format": "qcl",
        "content": "molecule CH4 {\n atoms {\n 这不是原子坐标\n}\n}",
    })))
    assert bad_qcl["error"] == "validation_failed"
    assert "qcl.Molecule" in bad_qcl["message"]


@pytest.mark.asyncio
async def test_open_molecule_board_normalizes_pseudo_qcl() -> None:
    """模型常见的 molecule/atoms 块语法应自动转成真实 qcl.Molecule 源码。"""
    bus = EventBus()
    sub = bus.subscribe("c-1")
    tools = make_tools(bus)
    pseudo = """molecule CH4 {
  atoms {
    C 0.0000 0.0000 0.0000
    H 0.6293 0.6293 0.6293
  }
  basis sto-3g
  charge 0
  multiplicity 1
}
"""
    result = json.loads(await tools.execute(ctx(), "open_molecule_board", json.dumps({
        "format": "qcl", "content": pseudo, "label": "甲烷",
    })))
    assert result["ok"] is True
    events = drain(sub)
    assert len(events) == 1
    code = events[0].data["content"]
    assert "qcl.Molecule" in code
    assert "C 0.0000 0.0000 0.0000; H 0.6293 0.6293 0.6293" in code
    assert '"sto-3g"' in code


def test_extract_board_payload_from_xyz_fence() -> None:
    from qap.agents.tools import extract_board_payload

    content = """已把苯的 XYZ 推送到画板 ✅

```xyz
12
Benzene (C6H6)
C 1.3970 0.0000 0.0000
H 2.4810 0.0000 0.0000
```
"""
    payload = extract_board_payload(content)
    assert payload is not None
    fmt, body, _ = payload
    assert fmt == "xyz"
    assert "Benzene" in body


def test_extract_board_payload_from_qcl_fence_and_pseudo() -> None:
    from qap.agents.tools import extract_board_payload

    real = "解释如下：\n\n```python\nimport qcl\nmol = qcl.Molecule('H 0 0 0; H 0 0 0.74', 'sto-3g')\n```\n"
    payload = extract_board_payload(real)
    assert payload is not None and payload[0] == "qcl" and "qcl.Molecule" in payload[1]

    pseudo = "```qcl\nmolecule H2 {\n atoms {\n H 0 0 0\n H 0 0 0.74\n }\n basis sto-3g\n}\n```"
    payload = extract_board_payload(pseudo)
    assert payload is not None and payload[0] == "qcl" and "qcl.Molecule" in payload[1]


def test_extract_board_payload_none_when_no_fence() -> None:
    from qap.agents.tools import extract_board_payload

    assert extract_board_payload("没有代码块，只有说明。") is None


@pytest.mark.asyncio
async def test_open_molecule_board_qcl_never_creates_molecule_placeholder() -> None:
    """format=qcl 是源码推送，不能落成「分子」占位卡；有能量时落成计算结果卡。"""
    bus = EventBus()
    ctx1 = ctx()
    tools = make_tools(bus)
    code = "import qcl\nmol = qcl.Molecule('H 0 0 0; Cl 0 0 1.2746', 'sto-3g')\n"
    await tools.execute(ctx1, "open_molecule_board", json.dumps({
        "format": "qcl", "content": code, "label": "HCl RHF/STO-3G", "energy_hartree": -455.134809702157,
    }))
    assert [a.type for a in ctx1.pending_artifacts] == ["result"]
    assert "计算结果" in ctx1.pending_artifacts[0].title
    assert ctx1.pending_artifacts[0].payload["energy_hartree"] == -455.134809702157

    ctx2 = ctx()
    await tools.execute(ctx2, "open_molecule_board", json.dumps({
        "format": "qcl", "content": code, "label": "HCl RHF/STO-3G",
    }))
    assert [a.type for a in ctx2.pending_artifacts] == ["code"]
    assert ctx2.pending_artifacts[0].payload["code"] == code

    ctx3 = ctx()
    await tools.execute(ctx3, "open_molecule_board", json.dumps({
        "format": "xyz", "content": "2\nHCl\nH 0 0 0\nCl 0 0 1.2746",
        "label": "HCl 氯化氢", "energy_hartree": -455.134809702157,
    }))
    assert [a.type for a in ctx3.pending_artifacts] == ["molecule"]
