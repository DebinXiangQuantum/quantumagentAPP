"""QCL 量子化学语言执行桥与 run_qcl 工具测试。

覆盖：
- 执行器机制：成功/非零退出/超时三种结果结构（用 ``sys.executable`` 跑普通脚本，
  不依赖 qcl，保证 CI 在未构建 Rust 扩展时也能跑）；
- 工具权限：仅 ``chemflow`` 子 Agent 可调用 ``run_qcl``；缺运行时返回结构化错误；
- 真实路径（可选，本机已 maturin 构建 qcl 时）：跑一段 H2 FCI 程序校验真实能量。
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from qap.agents.qcl_runtime import QclRunner
from qap.agents.tools import PlatformTools, ToolContext
from qap.core.config import ChemFlowConfig
from tests.test_runtime import Rig


REPO_ROOT = Path(__file__).resolve().parents[2]
QCL_PYTHON = REPO_ROOT.parent / "Qchemflow" / ".venv" / "bin" / "python"
requires_qcl = pytest.mark.skipif(
    not QCL_PYTHON.is_file(),
    reason="QCL runtime not built (maturin develop in Qchemflow/.venv)",
)


def make_runner(tmp_path: Path, python: Path | None = None) -> QclRunner:
    """构造在给定解释器上执行源码的 QCL 执行器（默认用当前解释器测机制）。"""
    return QclRunner(
        Path(python or sys.executable), tmp_path / "qcl", timeout_s=30, max_output_chars=200_000
    )


def make_tools(rig: Rig, runner: QclRunner | None) -> PlatformTools:
    return PlatformTools(
        rig.idgen,
        rig.tenants,
        rig.scheduler,
        rig.tasks,
        rig.registry.snapshot,
        qcl=runner,
    )


def make_context(agent_id: str) -> ToolContext:
    return ToolContext(
        conversation_id="c-1",
        tenant_id="demo",
        agent_id=agent_id,
        message_id="m-1",
        run_key="run-qcl-test",
    )


async def test_qcl_runner_success(tmp_path: Path) -> None:
    runner = make_runner(tmp_path)
    out = await runner.run("print('HI', 1 + 1)")
    assert out["ok"] is True
    assert out["returncode"] == 0
    assert "HI 2" in out["stdout"]
    assert out["runtime"] == "qcl"


async def test_qcl_runner_nonzero_exit(tmp_path: Path) -> None:
    runner = make_runner(tmp_path)
    out = await runner.run("import sys; print('BOOM', file=sys.stderr); sys.exit(3)")
    assert out["ok"] is False
    assert out["returncode"] == 3
    assert "BOOM" in out["stderr"]


async def test_qcl_runner_timeout(tmp_path: Path) -> None:
    runner = make_runner(tmp_path)
    out = await runner.run("import time; time.sleep(10)", timeout_s=0.5)
    assert out["ok"] is False
    assert out["timed_out"] is True


async def test_run_qcl_tool_dispatch_and_guard() -> None:
    rig = Rig()
    runner = make_runner(Path("/tmp"))
    tools = make_tools(rig, runner)

    # chemflow Agent：真实执行 print
    ok = json.loads(
        await tools.execute(make_context("chemflow"), "run_qcl", json.dumps({"code": "print('QCL_OK')"}))
    )
    assert ok["ok"] is True and "QCL_OK" in ok["stdout"]

    # 其他专家：结构化拒绝
    denied = json.loads(
        await tools.execute(make_context("algorithm-designer"), "run_qcl", json.dumps({"code": "print(1)"}))
    )
    assert denied["error"] == "validation_failed"
    assert "only available to the chemflow agent" in denied["message"]


async def test_run_qcl_tool_reports_missing_runtime() -> None:
    rig = Rig()
    tools = make_tools(rig, None)
    result = json.loads(
        await tools.execute(make_context("chemflow"), "run_qcl", json.dumps({"code": "print(1)"}))
    )
    assert result["error"] == "validation_failed"
    assert "QCL runtime is unavailable" in result["message"]


def test_qcl_spec_listed_for_chemflow() -> None:
    names = {spec["name"] for spec in PlatformTools.chemflow_specs()}
    assert "run_qcl" in names


def test_qcl_discover_returns_none_without_qcl(tmp_path: Path) -> None:
    """解释器导入不了 qcl（如 py3.12）时 discover 返回 None，不抛错。"""
    cfg = ChemFlowConfig(qcl_python=sys.executable, qcl_workdir=str(tmp_path / "qcl"))
    assert QclRunner.discover(cfg, tmp_path) is None


@requires_qcl
async def test_qcl_real_h2_fci(tmp_path: Path) -> None:
    runner = make_runner(tmp_path, python=QCL_PYTHON)
    code = (
        "import qcl\n"
        "@qcl.workflow\n"
        "def ground(molecule, active, cpu):\n"
        "    mf = qcl.scf.hf(molecule).to(cpu)\n"
        "    space = qcl.active_space(mf, active).to(cpu)\n"
        "    return qcl.fci.solve(space.hamiltonian, sector=space.sector).to(cpu).energy\n"
        "if __name__ == '__main__':\n"
        "    dev = qcl.Cluster.local().cpus[0]\n"
        "    plan = ground.compile(qcl.Molecule('H 0 0 0; H 0 0 0.74', basis='sto-3g'),\n"
        "                          qcl.Active(electrons=2, orbitals=2), dev)\n"
        "    print('ENERGY_HARTREE=', plan.run().value)\n"
    )
    out = await runner.run(code, timeout_s=120)
    assert out["ok"] is True, out["stderr"]
    line = [ln for ln in out["stdout"].splitlines() if "ENERGY_HARTREE" in ln][0]
    energy = float(line.split("=")[1].strip())
    assert energy == pytest.approx(-1.1372, abs=1e-3)


async def test_run_qcl_emits_three_cards(tmp_path: Path) -> None:
    """QCL 成功执行 → 结构卡片（从 qcl.Molecule 字面量）+ 结果卡片 + 代码卡片。"""
    rig = Rig()
    runner = make_runner(tmp_path)
    tools = make_tools(rig, runner)
    code = (
        'print("ENERGY_HARTREE=", -1.1372)\n'
        '# structure literal: qcl.Molecule("H 0 0 0; H 0 0 0.74", "sto-3g")\n'
    )
    ctx = make_context("chemflow")
    out = json.loads(await tools.execute(ctx, "run_qcl", json.dumps({"code": code})))
    assert out["ok"] is True
    assert [a.type for a in ctx.pending_artifacts] == ["molecule", "result", "code"]
    assert ctx.pending_artifacts[0].payload["format"] == "xyz"
    assert ctx.pending_artifacts[1].payload["kind"] == "qcl"
    assert ctx.pending_artifacts[2].payload["language"] == "qcl"
    assert ctx.pending_artifacts[2].payload["code"] == code
    history = ctx.pending_artifacts[1].payload
    assert history["run_id"] and history["run_id"] == ctx.pending_artifacts[2].payload["run_id"]
    assert history["stdout"] == out["stdout"]
    assert history["stderr"] == out["stderr"]


async def test_run_qcl_failure_emits_result_and_code_cards(tmp_path: Path) -> None:
    rig = Rig()
    runner = make_runner(tmp_path)
    tools = make_tools(rig, runner)
    ctx = make_context("chemflow")
    out = json.loads(await tools.execute(ctx, "run_qcl", json.dumps({"code": "raise SystemExit(2)"})))
    assert out["ok"] is False
    assert [a.type for a in ctx.pending_artifacts] == ["result", "code"]
    assert ctx.pending_artifacts[0].payload["status"] == "failed"
