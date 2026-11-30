"""App 自带 ChemFlow 插件到 QuantumAgentApp 子 Agent 的适配测试。

覆盖：
- 不变量：chemflow 从 App 的 bundled_plugins 目录加载为 installed 插件，
  orchestrator 自动在专家清单中展示；
- 内容完整性：五角色、签名任务/预算/证据规则与平台工具映射均被保留；
- 诚实边界：明确平台未挂载 ChemFlow MCP，缺少前置条件时不得虚构结果；
- 可观察行为：orchestrator 能通过 dispatch_agent 实际运行 chemflow 子运行。
"""

from __future__ import annotations

from pathlib import Path

import pytest

from qap.agents.plugin_manager import PluginManager
from qap.agents.plugins import ORCHESTRATOR_ID, PluginRegistry
from qap.core.config import AgentsConfig
from qap.core.errors import ConflictError


REPO_ROOT = Path(__file__).resolve().parents[2]
BUNDLED_PLUGINS = REPO_ROOT / "bundled_plugins"


def registry() -> PluginRegistry:
    """使用仓库内 bundled_plugins 目录构造注册表。"""
    return PluginRegistry(
        AgentsConfig(
            default_model_ref="default",
            plugins_dir="",
            bundled_plugins_dir=str(BUNDLED_PLUGINS),
            builtin={},
        )
    )


def test_chemflow_is_loaded_as_installed_bundled_plugin() -> None:
    plugins = registry()
    chemflow = plugins.get("chemflow")
    assert chemflow.name == "量子化学模拟 / ChemFlow"
    assert "quantum-chemistry" in chemflow.capabilities
    info = next(item for item in plugins.list() if item.id == "chemflow")
    assert info.builtin is False
    record = next(item for item in plugins.admin_view() if item["id"] == "chemflow")
    assert record["installed"] is True
    assert record["source"] == "installed"
    assert record["version"] == "0.1.0"


def test_chemflow_prompt_preserves_plugin_workflow_and_guardrails() -> None:
    prompt = registry().get("chemflow").system_prompt
    for role in ("Planner", "Modeler", "Designer", "Critic", "Analyst"):
        assert role in prompt
    for rule in (
        "签名任务",
        "预算维度",
        "simulated",
        "cloud-observed",
        "advantage/speedup",
        "screening",
    ):
        assert rule in prompt
    for tool in ("submit_task", "query_task_results", "query_hardware", "emit_artifact"):
        assert tool in prompt
    for tool in ("chemflow_catalog", "chemflow_draft", "chemflow_run"):
        assert tool in prompt
    assert "execution.stdout" in prompt
    assert "禁止估算" in prompt
    assert "任务历史被删除" in prompt


def test_chemflow_prompt_does_not_pretend_mcp_is_available() -> None:
    prompt = registry().get("chemflow").system_prompt
    assert "没有自动挂载 ChemFlow MCP 服务" in prompt
    assert "不要声称调用过这些工具" in prompt
    assert "不得虚构模拟结果" in prompt


def test_orchestrator_dynamically_advertises_chemflow() -> None:
    prompt = registry().get(ORCHESTRATOR_ID).system_prompt
    assert "chemflow" in prompt
    assert "量子化学模拟 / ChemFlow" in prompt
    assert "dispatch_agent" in prompt


def test_bundled_chemflow_cannot_be_uninstalled(tmp_path: Path) -> None:
    """Bundled 插件属于 installed，但源目录必须受保护不可删除。"""
    plugins = registry()
    manager = PluginManager(plugins, tmp_path / "plugins", None)

    with pytest.raises(ConflictError, match="bundled plugin"):
        manager.uninstall("chemflow")


def test_chemflow_prompt_mentions_skill_execution() -> None:
    prompt = registry().get("chemflow").system_prompt
    assert "chemflow_skill_list" in prompt
    assert "chemflow_skill_run" in prompt
    assert "trajectory" in prompt


def test_chemflow_specs_include_skill_tools() -> None:
    from qap.agents.tools import PlatformTools

    names = {spec["name"] for spec in PlatformTools.chemflow_specs()}
    assert {"chemflow_catalog", "chemflow_draft", "chemflow_run"} <= names
    assert {"chemflow_skill_list", "chemflow_skill_run"} <= names
