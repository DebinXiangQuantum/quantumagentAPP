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
