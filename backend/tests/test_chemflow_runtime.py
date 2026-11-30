"""ChemFlow CLI 桥与专属工具的集成测试。

覆盖：
- 不变量：仅 ``chemflow`` 子 Agent 可见并可调用三个 ChemFlow 工具；
- 非法输入拒绝：缺少 CLI、缺少签名任务/公钥时返回结构化错误；
- 可观察行为：真实 Qchemflow 目录、草稿、签名任务执行与报告读回；
- 边界：只发现 App 内 bundled_plugins 运行时，不回退到相邻源码仓库。

真实 CLI 用例在 App 内虚拟环境不存在时跳过；其余用例使用临时脚本或测试
替身，确保主仓库 CI 不依赖外部源码树。
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest

from qap.agents.chemflow_runtime import ChemFlowRuntime
from qap.agents.tools import PlatformTools, ToolContext
from qap.core.config import ChemFlowConfig
from qap.core.errors import ValidationFailed
from tests.test_runtime import Rig


REPO_ROOT = Path(__file__).resolve().parents[2]
QCHEMFLOW_COMMAND = (
    REPO_ROOT / "bundled_plugins/chemflow/.venv/bin/chemflow"
)
requires_qchemflow = pytest.mark.skipif(
    not QCHEMFLOW_COMMAND.is_file(),
    reason="App-local ChemFlow runtime is unavailable; run bundled_plugins/chemflow/bootstrap-runtime.sh",
)


def make_runtime(tmp_path: Path) -> ChemFlowRuntime:
    """构造指向 App 内 ChemFlow 安装的真实执行器。"""
    return ChemFlowRuntime(
        QCHEMFLOW_COMMAND,
        tmp_path / "chemflow",
        timeout_seconds=60,
        max_output_chars=200_000,
    )


def run_cli(*args: str, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    """同步调用 Qchemflow 人工操作命令（测试中模拟带外签名者）。"""
    return subprocess.run(
        [str(QCHEMFLOW_COMMAND), *args],
        check=True,
        capture_output=True,
        text=True,
        env=env,
    )


def signed_frontier_task(tmp_path: Path) -> tuple[Path, Path]:
    """生成密钥、未签名草稿并冻结一份真实 TaskRecord。"""
    keys = tmp_path / "keys"
    drafts = tmp_path / "drafts"
    task = tmp_path / "task.json"
    env = dict(os.environ)
    env["CHEMFLOW_KEY_PASSPHRASE"] = "runtime-test-passphrase"
    run_cli("--key-dir", str(keys), "keys", "init", "--dir", str(keys), env=env)
    run_cli("app", "draft", "frontier_orbitals", "--example", "--out", str(drafts))
    draft = sorted(drafts.glob("frontier_orbitals-*.json"))[0]
    run_cli(
        "--key-dir",
        str(keys),
        "task",
        "freeze",
        "--from",
        str(draft),
        "--approver",
        "pytest-human",
        "--out",
        str(task),
        env=env,
    )
    return task, keys / "public.pem"


def test_discover_prefers_bundled_app_runtime_and_honors_disable(tmp_path: Path) -> None:
    """命令为空时发现 App 内 .venv；相邻仓库即使存在也不得越界。"""
    app_dir = tmp_path / "app"
    bundled = app_dir / "bundled_plugins/chemflow/.venv/bin/chemflow"
    bundled.parent.mkdir(parents=True)
    bundled.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    bundled.chmod(0o755)
    adjacent = tmp_path / "Qchemflow/.venv/bin/chemflow"
    adjacent.parent.mkdir(parents=True)
    adjacent.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    adjacent.chmod(0o755)
    config = ChemFlowConfig(output_dir="data/chemflow")

    runtime = ChemFlowRuntime.discover(config, app_dir)

    assert runtime is not None
    assert runtime.command == bundled.resolve()
    assert runtime.output_dir == (app_dir / "data/chemflow").resolve()
    assert ChemFlowRuntime.discover(config.model_copy(update={"enabled": False}), app_dir) is None


def test_discover_does_not_fall_back_to_adjacent_checkout(tmp_path: Path) -> None:
    """只有外部 Qchemflow 时返回 None，避免再次隐式依赖仓库外代码。"""
    adjacent = tmp_path / "Qchemflow/.venv/bin/chemflow"
    adjacent.parent.mkdir(parents=True)
    adjacent.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    adjacent.chmod(0o755)
    app_dir = tmp_path / "app"
    app_dir.mkdir()

    assert ChemFlowRuntime.discover(ChemFlowConfig(), app_dir) is None


def test_discover_accepts_bare_command_from_path(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``[chemflow].command`` 允许写 PATH 中的裸命令名。"""
    command = tmp_path / "bin/chemflow"
    command.parent.mkdir()
    command.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    command.chmod(0o755)
    monkeypatch.setenv("PATH", str(command.parent))

    runtime = ChemFlowRuntime.discover(
        ChemFlowConfig(command="chemflow", output_dir=str(tmp_path / "out")),
        tmp_path,
    )

    assert runtime is not None
    assert runtime.command == command.resolve()


@requires_qchemflow
async def test_catalog_and_draft_use_real_qchemflow_cli(tmp_path: Path) -> None:
    """目录与草稿来自真实 CLI，且草稿保持未签名供人工审查。"""
    runtime = make_runtime(tmp_path)

    catalog = await runtime.catalog()
    ids = {item["id"] for item in catalog["applications"]}
    assert {"ground_state_energy", "frontier_orbitals"} <= ids

    drafted = await runtime.draft(
        "run-catalog-draft",
        "frontier_orbitals",
        inputs=None,
        parameters=None,
        example=True,
    )
    assert len(drafted["drafts"]) == 3
    assert all("signature" not in draft for draft in drafted["drafts"])
    assert all(Path(path).is_file() for path in drafted["files"])


@requires_qchemflow
async def test_run_signed_returns_real_summary_and_report(tmp_path: Path) -> None:
    """已签名任务经真实 CLI 执行并读回数值、决策与报告文件。"""
    task, public_key = signed_frontier_task(tmp_path)
    runtime = make_runtime(tmp_path)

    result = await runtime.run_signed("run-signed-1", str(task), str(public_key))

    assert result["exit_code"] == 0
    assert result["decision"] == "stop"
    assert result["summary"]["results"][0]["gate_verdict"] == "PASS"
    assert "hartree" in result["summary"]["results"][0]["value"]
    assert result["report"].startswith("# ChemFlow decision report")
    assert Path(result["paths"]["summary"]).is_file()
    assert Path(result["paths"]["report"]).is_file()


async def test_run_signed_rejects_missing_task_before_cli(tmp_path: Path) -> None:
    """不存在的签名任务必须在创建运行目录前拒绝。"""
    runtime = make_runtime(tmp_path)
    key = tmp_path / "public.pem"
    key.write_text("not-used", encoding="utf-8")

    with pytest.raises(ValidationFailed, match="task_file is not a file"):
        await runtime.run_signed("run-missing", str(tmp_path / "missing.json"), str(key))


class _FakeChemFlowRuntime:
    """工具层测试替身：只记录调用，不启动子进程。"""

    def __init__(self) -> None:
        self.calls: list[tuple] = []

    async def catalog(self) -> dict:
        """返回固定目录载荷。"""
        self.calls.append(("catalog",))
        return {"applications": [{"id": "frontier_orbitals"}]}

    async def draft(
        self,
        run_id: str,
        app_id: str,
        *,
        inputs: dict | None,
        parameters: dict | None,
        example: bool,
    ) -> dict:
        """返回固定草稿载荷并记录参数。"""
        self.calls.append(("draft", run_id, app_id, inputs, parameters, example))
        return {"drafts": [], "files": []}

    async def run_signed(self, run_id: str, task_file: str, public_key_file: str) -> dict:
        """返回固定运行结果并记录路径参数。"""
        self.calls.append(("run", run_id, task_file, public_key_file))
        return {"exit_code": 0, "decision": "stop"}


def make_tools(rig: Rig, runtime: object | None) -> PlatformTools:
    """构造注入了 ChemFlow 替身的平台工具实例。"""
    return PlatformTools(
        rig.idgen,
        rig.tenants,
        rig.scheduler,
        rig.tasks,
        rig.registry.snapshot,
        chemflow=runtime,  # type: ignore[arg-type]
    )


def make_context(agent_id: str) -> ToolContext:
    """构造只用于工具权限测试的最小运行上下文。"""
    return ToolContext(
        conversation_id="c-1",
        tenant_id="demo",
        agent_id=agent_id,
        message_id="m-1",
        run_key="run-tool-test",
    )


async def test_chemflow_tools_dispatch_to_runtime_and_reject_other_agents() -> None:
    """chemflow 工具转发到执行桥；其他专家获得结构化拒绝。"""
    rig = Rig()
    fake = _FakeChemFlowRuntime()
    tools = make_tools(rig, fake)

    catalog = json.loads(await tools.execute(make_context("chemflow"), "chemflow_catalog", "{}"))
    assert catalog["applications"][0]["id"] == "frontier_orbitals"

    denied = json.loads(
        await tools.execute(make_context("algorithm-designer"), "chemflow_catalog", "{}")
    )
    assert denied["error"] == "validation_failed"
    assert "only available to the chemflow agent" in denied["message"]
    assert len(fake.calls) == 1


def test_chemflow_tool_specs_are_exposed_only_to_chemflow_agent() -> None:
    """运行时只给 chemflow 子 Agent 合并三个专属工具声明。"""
    rig = Rig()
    chemflow_names = {spec["name"] for spec in PlatformTools.chemflow_specs()}

    for agent_id in ("chemflow", "algorithm-designer", "orchestrator"):
        names = {spec["name"] for spec in rig.runtime._combined_tool_specs(  # noqa: SLF001
            rig.plugins.get(agent_id)
        )}
        assert (chemflow_names <= names) is (agent_id == "chemflow")


async def test_chemflow_tools_report_missing_cli_structurally() -> None:
    """部署未发现 Qchemflow 时，chemflow Agent 得到可纠错错误。"""
    rig = Rig()
    tools = make_tools(rig, None)

    result = json.loads(
        await tools.execute(make_context("chemflow"), "chemflow_catalog", "{}")
    )

    assert result["error"] == "validation_failed"
    assert "ChemFlow CLI is unavailable" in result["message"]
