"""QuantumAgentApp 自带的 ChemFlow 插件入口。

该插件只声明 Agent 身份与提示词；实际的 ChemFlow CLI 位于同目录
``runtime/``，由独立 Python 3.11 虚拟环境执行。将 CLI 留在子进程中可避免
后端 Python 3.12 与 ChemFlow 的 ``>=3.11,<3.12`` 约束冲突。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Sequence

from .prompt import build_chemflow_system_prompt, chemflow_capabilities


@dataclass(frozen=True)
class ChemFlowPlugin:
    """AgentPlugin 协议的结构化实现（无平台私有基类依赖）。"""

    id: str
    name: str
    description: str
    capabilities: Sequence[str]
    model_ref: str
    system_prompt: str
    tools: Sequence[object]
    version: str


def create_plugin() -> ChemFlowPlugin:
    """构造 ChemFlow 插件实例，供 QAP 插件加载器调用。"""
    return ChemFlowPlugin(
        id="chemflow",
        name="量子化学模拟 / ChemFlow",
        description=(
            "量子化学子 Agent：规划、建模、候选设计、证据批评与真实执行；"
            "使用 App 自带 ChemFlow 运行时处理人工已签名任务"
        ),
        capabilities=tuple(chemflow_capabilities()),
        model_ref="default",
        system_prompt=build_chemflow_system_prompt(),
        tools=(),
        version="0.1.0",
    )


__all__ = ["ChemFlowPlugin", "create_plugin"]
