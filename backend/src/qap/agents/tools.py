"""平台级工具（契约 §8）：所有 Agent 可用，由 Runtime 注入。

四个工具（声明即 JSON Schema，执行结果一律 JSON 字符串）：
- ``emit_artifact(artifact)``：附加可视化产物到当前消息。载荷经 §6 校验，
  非法载荷生成侧拒绝（错误以 ``{"error": ...}`` 回给模型，可自纠错）；
- ``submit_task(name, steps)``：提交 DAG 任务（steps 为 StepSpec 数组，
  depends_on 用前序下标）；受租户并发配额约束（QuotaError → 工具错误）；
- ``query_hardware()``：返回节点与活动分配（回答"哪个 Agent 在用哪块 GPU"）；
- ``dispatch_agent(agent_id, instruction)``（v1.1）：编排 Agent 独占——
  以目标专家的 system_prompt+tools 跑一轮子推理并返回其回复；非
  orchestrator 调用或嵌套超深（>1）→ 结构化工具错误（可自纠错）。
"""

from __future__ import annotations

import asyncio
import inspect
import json
import math
import os
import re
from dataclasses import dataclass, field
from typing import Awaitable, Callable, Protocol

from qap.agents.confirmations import ConfirmationRegistry
from qap.agents.chemflow_runtime import CHEMFLOW_AGENT_ID
from qap.agents.chemflow_runtime import ChemFlowRuntime
from qap.agents.chemflow_skills import ChemFlowSkills
from qap.agents.chemflow_native import ChemFlowNative, is_coordinate_spec, resolve_preset
from qap.agents import protein_db
from qap.agents.qcl_runtime import QclRunner
from qap.agents.plugins import ORCHESTRATOR_ID
from qap.core.clock import utcnow_iso
from qap.core.errors import QapError, ValidationFailed
from qap.core.ids import IdGenerator
from qap.domain.models import Artifact, Task
from qap.domain.store import TaskStore
from qap.events.bus import EventBus
from qap.orchestrator.dag import StepSpec, build_steps, validate_step_specs
from qap.orchestrator.scheduler import Scheduler
from qap.orchestrator.step_context import current_dispatch_step
from qap.tenancy.service import TenantService


@dataclass
class ToolContext:
    """一次 Agent 运行的工具执行上下文（平台工具的"当前消息"等锚点）。

    ``dispatch_depth``（v1.1 §8）：0 = 会话主运行；1 = 被 dispatch_agent
    派出的子运行（不可再分派）。
    """

    conversation_id: str
    tenant_id: str
    agent_id: str
    message_id: str
    run_key: str
    dispatch_depth: int = 0
    #: 本次运行累计的产物（Runtime 在 message.completed 时落库）
    pending_artifacts: list[Artifact] = field(default_factory=list)
    #: 本次运行是否已经通过 open_molecule_board 推送过内容（防止重复注入）
    studio_injected: bool = False
    #: v1.18：主运行的步骤时间线——dispatch 子运行共享它，把子专家的
    #: 思考/工具调用也按序并入同一条时间线（一条一条显示）。
    step_timeline: object | None = None
    #: v1.20：用户在确认闸门选择「取消」→ True（Runtime 立即停止工具循环）。
    cancelled_by_user: bool = False
    #: 本轮来自工作台的「让 Agent 修改」。仅能委派编写、交付源码，不能触发计算。
    studio_edit_only: bool = False

    def allows_tool(self, name: str) -> bool:
        """声明和调度使用相同白名单。模型即便输出隐藏的工具名，也不会执行。"""
        return not self.studio_edit_only or name in {"dispatch_agent", "open_molecule_board"}


class HardwareSnapshotFn(Protocol):
    """硬件快照提供者（NodeRegistry.snapshot 的依赖注入接口）。"""

    def __call__(self) -> list: ...


#: dispatch_agent 的执行器接口：(父上下文, 目标 agent, 指令) → 结构化结果。
#: 由 AgentRuntime.run_subagent 注入（组装期绑定，避免构造环）。
DispatcherFn = Callable[[ToolContext, str, str], Awaitable[dict]]


_EMIT_ARTIFACT_SPEC = {
    # v1.11 提示模型：circuit 的 title 建议含算法名与层深（如 "QAOA p=2 线路"）
    "name": "emit_artifact",
    "description": "附加一个可视化产物（circuit/counts/waveform）到当前回复消息",
    "parameters": {
        "type": "object",
        "properties": {
            "artifact": {
                "type": "object",
                "description": "产物信封：{type, title, payload}",
                "properties": {
                    "type": {"type": "string"},
                    "title": {"type": "string"},
                    "payload": {"type": "object"},
                },
                "required": ["type", "payload"],
            }
        },
        "required": ["artifact"],
    },
}

_SUBMIT_TASK_SPEC = {
    "name": "submit_task",
    "description": "提交一个 DAG 任务（依赖用前序步骤下标表达）交由平台调度",
    "parameters": {
        "type": "object",
        "properties": {
            "name": {"type": "string", "description": "任务名"},
            "steps": {
                "type": "array",
                "description": "步骤数组；depends_on 引用更早元素的下标",
                        "items": {
                            "type": "object",
                            "properties": {
                                "name": {"type": "string"},
                                "kind": {"type": "string", "enum": ["classical", "quantum", "agent"]},
                                "detail": {"type": "string"},
                                "depends_on": {"type": "array", "items": {"type": "integer"}},
                                "circuit": {
                                    "type": "object",
                                    "description": (
                                        "v1.4 quantum 步线路（§6 载荷：qubits + "
                                        "operations[gate/targets/controls/theta]）；"
                                        "真机线路必须包含末端 MEASURE；"
                                        "logicalcloud 模式将真实提交真机执行"
                                    ),
                                },
                                "shots": {
                                    "type": "integer",
                                    "description": "采样数（缺省 1024）",
                                },
                                "code": {
                                    "type": "string",
                                    "description": (
                                        "v1.7 classical 步 Python 源码——代码在"
                                        "计算节点机器上真实执行（后端只分发）；"
                                        "stdout/stderr/exit/实测时长经 "
                                        "query_task_results 的 execution 字段读回"
                                    ),
                                },
                                "packages": {
                                    "type": "array", "items": {"type": "string"},
                                    "description": "节点环境需额外安装的 pip 包（幂等；qchemflow/qcl、numpy 等已预装，无需填写）",
                                },
                                "node_id": {
                                    "type": "string",
                                    "description": (
                                        "指定执行节点，必须使用 query_hardware "
                                        "返回的 lq-<name>；禁止使用 qpu-quanta-* "
                                        "旧模拟节点名；缺省自动选首个 online QPU"
                                    ),
                                },
                            },
                            "required": ["name", "kind"],
                        },
            },
        },
        "required": ["name", "steps"],
    },
}


_PSEUDO_QCL_RE = re.compile(r"\bmolecule\s+\w+\s*\{", re.IGNORECASE)
_ATOMS_BLOCK_RE = re.compile(r"\batoms\s*\{", re.IGNORECASE)


def _find_block(text: str, match: re.Match[str]) -> str | None:
    """从 ``{`` 起做括号匹配，返回块内文本（不含最外层花括号）。"""
    start = text.find("{", match.start())
    if start < 0:
        return None
    depth = 0
    for i in range(start, len(text)):
        ch = text[i]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return text[start + 1 : i]
    return None


def _strip_atom_line(line: str) -> str:
    line = line.split("#", 1)[0].split("//", 1)[0].strip()
    return line


def normalize_pseudo_qcl(content: str) -> str | None:
    """把模型常见的 ``molecule X { atoms { ... } basis ... }`` 伪语法转成真实 QCL。

    返回 ``None`` 表示不像伪 QCL，调用方应保持原样（再走校验）。
    转换失败（拿不到原子坐标）时抛 ``ValidationFailed``。
    """
    m = _PSEUDO_QCL_RE.search(content)
    if not m:
        return None
    body = _find_block(content, m)
    if body is None:
        raise ValidationFailed("QCL 代码里的 molecule 块缺少闭合大括号。")
    atoms_match = _ATOMS_BLOCK_RE.search(body)
    if not atoms_match:
        raise ValidationFailed(
            "QCL 代码里的 molecule 块缺少 atoms { ... } 原子坐标。请改用 "
            "qcl.Molecule('元素 x y z; ...', '基组') 语法。"
        )
    atoms_body = _find_block(body, atoms_match)
    if atoms_body is None:
        raise ValidationFailed("QCL 代码里的 atoms 块缺少闭合大括号。")

    atoms: list[str] = []
    for raw in atoms_body.splitlines():
        line = _strip_atom_line(raw)
        if not line:
            continue
        parts = line.split()
        if len(parts) < 4:
            raise ValidationFailed(f"无法识别原子行：{raw.strip()!r}；请改用 qcl.Molecule('元素 x y z; ...', '基组')")
        try:
            [float(x) for x in parts[1:4]]
        except ValueError as exc:
            raise ValidationFailed(f"无法识别原子坐标：{raw.strip()!r}；请改用 qcl.Molecule('元素 x y z; ...', '基组')") from exc
        atoms.append(" ".join(parts[:4]))
    if not atoms:
        raise ValidationFailed("QCL 代码里没有读到任何原子坐标。")

    basis = "sto-3g"
    basis_match = re.search(r"\bbasis\s+['\"]?([^\s'\";}]+)", content, re.IGNORECASE)
    if basis_match:
        basis = basis_match.group(1)
    charge = 0
    charge_match = re.search(r"\bcharge\s+(-?\d+)", content, re.IGNORECASE)
    if charge_match:
        charge = int(charge_match.group(1))
    multiplicity = 1
    mult_match = re.search(r"\bmultiplicity\s+(\d+)", content, re.IGNORECASE)
    if mult_match:
        multiplicity = int(mult_match.group(1))
    spin = max(multiplicity - 1, 0)

    coords = "; ".join(atoms)
    extras = []
    if charge:
        extras.append(f"charge={charge}")
    if spin:
        extras.append(f"spin={spin}")
    suffix = (", " + ", ".join(extras)) if extras else ""
    return (
        "import qcl\n\n"
        f"mol = qcl.Molecule(\"{coords}\", \"{basis}\"{suffix})\n"
    )

_FENCE_RE = re.compile(r"```([A-Za-z0-9_.+-]*)\s*\n(.*?)```", re.DOTALL)
_FENCE_FORMATS = {
    "xyz": "xyz",
    "sdf": "sdf",
    "mol": "molfile",
    "molfile": "molfile",
    "mol2": "mol2",
    "pdb": "pdb",
}
_FENCE_QCL = {"qcl", "python", "py"}


def extract_board_payload(content: str) -> tuple[str, str, str] | None:
    """从助手最终回复里提取可直接送画板的代码块（兜底用）。

    模型有时只把结构/QCL 贴在回复里而没有真正调用 ``open_molecule_board``；
    Runtime 在收束时用本函数兜底发布 ``studio.inject``，保证画板能打开。

    :returns: ``(format, content, label)``；没有可用代码块时返回 None。
    """
    if not content:
        return None
    for match in _FENCE_RE.finditer(content):
        lang = (match.group(1) or "").strip().lower()
        body = match.group(2)
        if not body.strip():
            continue
        if lang in _FENCE_FORMATS:
            return _FENCE_FORMATS[lang], body, ""
        if lang in _FENCE_QCL:
            if "qcl.Molecule" in body:
                return "qcl", body, ""
            try:
                normalized = normalize_pseudo_qcl(body)
            except ValidationFailed:
                normalized = None
            if normalized is not None:
                return "qcl", normalized, ""
    return None

#: 分子画板可接收的内容格式与大小上限（浏览器端解析）。
_STUDIO_FORMATS = {"qcl", "molfile", "sdf", "xyz", "mol2", "pdb"}
_STUDIO_MAX_BYTES = 200_000


def _fmt_ha(value: object) -> str | None:
    """有限数值 → 6 位小数字符串；缺失/非有限返回 None（卡片不显示该行）。"""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    if not math.isfinite(number):
        return None
    return f"{number:.6f}"


_QCL_MOLECULE_RE = re.compile(
    r"qcl\.Molecule\(\s*[fFrRbB]*(?P<q>\"\"\"|'''|\"|')(?P<atoms>.*?)(?P=q)",
    re.DOTALL,
)
_QCL_BASIS_RE = re.compile(r"basis\s*=\s*[\"']([^\"']+)[\"']")
_QCL_BASIS_POS_RE = re.compile(r"^\s*,\s*[\"']([^\"']+)[\"']")


def extract_qcl_molecule(code: str) -> tuple[str, str]:
    """从 QCL 源码里静态取 ``qcl.Molecule("...", basis)`` 的 (坐标串, 基组)。

    只做字面量匹配（含三引号 / f 前缀）；含 ``{...}`` 插值的 f-string 不是
    可静态确定的坐标 → 返回空串，调用方就不出结构卡片（绝不编造）。
    """
    text = str(code or "")
    m = _QCL_MOLECULE_RE.search(text)
    if m is None:
        return "", ""
    atoms = (m.group("atoms") or "").strip()
    if "{" in atoms and "}" in atoms:
        return "", ""  # f-string 插值：坐标在运行时才确定，不能静态出卡片
    tail = text[m.end(): m.end() + 240]
    bm = _QCL_BASIS_RE.search(tail)
    if bm is not None:
        return atoms, bm.group(1)
    pm = _QCL_BASIS_POS_RE.match(tail)
    return atoms, (pm.group(1) if pm is not None else "")

_MOLECULE_BOARD_SPEC = {
    "name": "open_molecule_board",
    "description": (
        "把结构文件或 QCL 代码送到前端「分子画板」。结构文件（molfile/sdf/xyz/mol2/pdb）"
        "载入右侧 2D 画板与 3D 预览，QCL 进入左侧编辑器。用户可主动运行代码并把结构"
        "发回对话。content 为文件全文或 QCL 源码（≤200KB）。"
        "当 format='qcl' 时，content 必须是真实的 Qchemflow QCL 源码："
        "用 `qcl.Molecule('原子坐标字符串', '基组', charge=0, spin=0, unit='angstrom')` "
        "构造分子，坐标写成 PySCF 原子字符串，如 "
        "`mol = qcl.Molecule('H 0 0 0; H 0 0 0.74', 'sto-3g')`。"
        "不要发明 `molecule X { atoms { ... } }` 之类的自定义块语法，画板解析不了。"
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "format": {
                "type": "string",
                "enum": ["qcl", "molfile", "sdf", "xyz", "mol2", "pdb"],
                "description": "内容格式：qcl 代码或结构文件格式",
            },
            "content": {
                "type": "string",
                "description": "文件全文或 QCL 源码（不超过 200KB）",
            },
            "label": {
                "type": "string",
                "description": "在画板中显示的标题（如分子名），可省略",
            },
            "energy_hartree": {
                "type": "number",
                "description": (
                    "若本次分子计算得到了能量（Hartree，如 VQE 能量），填入该数值；"
                    "对话里的分子结果卡片会显示它。没有能量时省略。"
                ),
            },
            "run_id": {
                "type": "string",
                "description": "若结果对应一次 ChemFlow 分子轨迹，填入其 run_id（可省略）",
            },
        },
        "required": ["format", "content"],
    },
}

_SHOW_MOLECULE_STRUCTURE_SPEC = {
    "name": "show_molecule_structure",
    "description": (
        "按分子名/中文别名/化学式/SMILES，或蛋白质名/PDB ID 解析结构，并在对话里直接"
        "给出该「分子结构卡片」（3D 渲染 + 分子式/原子数 + 『查看分子画板详细报告』按钮；"
        "蛋白质则给 RCSB PDB 的真实结构卡片：3D 卡通渲染 + 残基数/链/原子数）。"
        "只要用户提到某个分子（哪怕只是随口一句、没要求画图/计算，例如『苯』『蛋白质』"
        "『血红蛋白』『1UBQ』），都要调用本工具为该分子出结构卡片；它只解析并展示结构，"
        "不做计算（要做计算请再调 chemflow_run_molecule / run_qcl）。"
        "解析不到时如实告诉用户需要 SMILES、坐标或 PDB ID。"
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "molecule": {
                "type": "string",
                "description": (
                    "分子名（苯/乙醇/水…）、化学式（C6H6/H2O）、SMILES（c1ccccc1），"
                    "或蛋白质名（血红蛋白/胰岛素）与 4 位 PDB ID（1UBQ/1HHO）"
                ),
            },
            "label": {"type": "string", "description": "卡片标题（可省略，默认用化学式/名称）"},
        },
        "required": ["molecule"],
    },
}

_REQUEST_CONFIRMATION_SPEC = {
    "name": "request_confirmation",
    "description": (
        "人在回路确认闸门：向用户展示一段确认问题并**停下来等用户点「确认」或「取消」**。"
        "需要一个耗时的计算前（例如真正运行 chemflow_run_molecule / run_qcl / "
        "submit_task / chemflow_skill_run 之前），先把方案摆给用户看——"
        "show_molecule_structure 出结构卡片 → emit_artifact（type=code）出要执行的代码卡片 → "
        "query_hardware 查看可用节点并在正文说明将用哪个节点——然后调用本工具。"
        "工具返回 {decision: 'confirm'|'cancel', ...}：confirm 才可继续执行计算；"
        "cancel 则必须立即停止后续计算，不要提交任何任务或产物。"
        "用户每次在真正开始一次耗时计算前都应先确认。"
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "question": {
                "type": "string",
                "description": "向用户确认的问题（一句话，如『确认开始计算 苯 的基态能量吗？』）",
            },
            "summary": {
                "type": "string",
                "description": (
                    "可选的方案摘要（将被用户确认的要点：分子/方法/基组/活性空间/"
                    "拟用节点等，简短文本或 Markdown）"
                ),
            },
        },
        "required": ["question"],
    },
}

_QUERY_HARDWARE_SPEC = {
    "name": "query_hardware",
    "description": "查询硬件节点与活动分配（谁在用哪块 GPU/QPU/CPU）",
    "parameters": {"type": "object", "properties": {}},
}

_QUERY_TASK_RESULTS_SPEC = {
    "name": "query_task_results",
    "description": (
        "查询已提交任务的真实执行结果：状态/每步的执行节点、云端任务 id、"
        "实测时长、classical 节点执行详情 execution（含 stdout/stderr/"
        "exit_code/duration_ms/peak_rss_mb/timed_out）与真实测量计数 counts"
        "（真机 cloud-observed）。classical 计算应按 execution.stdout 读取真实输出。"
        "提交任务后轮询本工具获取真实计数，再基于真实数据完成最终分析——"
        "禁止在计数未返回前编造任何结果数值"
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "task_id": {"type": "string", "description": "submit_task 返回的任务 id"}
        },
        "required": ["task_id"],
    },
}

_CHEMFLOW_CATALOG_SPEC = {
    "name": "chemflow_catalog",
    "description": "列出 Qchemflow 支持的量子化学应用（只读，无计算）",
    "parameters": {"type": "object", "properties": {}},
}

_CHEMFLOW_DRAFT_SPEC = {
    "name": "chemflow_draft",
    "description": (
        "根据 Qchemflow 应用生成未签名 TaskSpec 草稿。草稿必须由人类带外审查、"
        "签名后才能执行；本工具不会读取私钥或代替人工批准"
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "app_id": {"type": "string", "description": "chemflow_catalog 返回的应用 id"},
            "inputs": {
                "type": "object",
                "description": "Qchemflow 应用输入，例如 {molecule:{atoms:'H 0 0 0; H 0 0 0.74'}}",
            },
            "parameters": {"type": "object", "description": "应用参数覆盖（basis/error/wall_s 等）"},
            "example": {"type": "boolean", "description": "使用该应用的示例输入"},
        },
        "required": ["app_id"],
    },
}

_CHEMFLOW_RUN_SPEC = {
    "name": "chemflow_run",
    "description": (
        "执行人类已签名的 Qchemflow 任务：校验公钥、运行真实计算并读回 "
        "summary.json 与 report.md。仅接受本机 task/public-key 文件路径"
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "task_file": {"type": "string", "description": "人类签名的 Qchemflow task JSON 路径"},
            "public_key_file": {"type": "string", "description": "与任务对应的公钥 PEM 路径"},
        },
        "required": ["task_file", "public_key_file"],
    },
}

_CHEMFLOW_SKILL_LIST_SPEC = {
    "name": "chemflow_skill_list",
    "description": "列出 bundled ChemFlow 插件声明的量子化学技能（只读，无计算）",
    "parameters": {"type": "object", "properties": {}},
}

_CHEMFLOW_SKILL_RUN_SPEC = {
    "name": "chemflow_skill_run",
    "description": (
        "用指定技能在 logicalcloud 真机上真实跑一次分子模拟：PySCF 经典基准 "
        "(HF/MP2/CCSD/CCSD(T)/FCI) → 生成 HF 参考态线路 → 真机采样 → 校验真机 "
        "counts 并判读能量。每次运行逐步写入运行轨迹（trajectory）。未返回真实 "
        "job_id 与 counts 前不得声称已取得真机结果"
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "skill": {"type": "string", "description": "chemflow_skill_list 返回的技能 id"},
            "molecule": {"type": "string",
                         "description": "pyscf 原子坐标，如 'H 0 0 0; H 0 0 0.74' 或 'O 0 0 0; H 0 0 0.96; H 0 0.96 0'"},
            "basis": {"type": "string", "description": "基组（缺省 sto-3g）"},
            "charge": {"type": "integer", "description": "总电荷（缺省 0）"},
            "spin": {"type": "integer", "description": "2S = n_alpha - n_beta（缺省 0）"},
            "active_n_orb": {"type": "integer", "description": "活性空间轨道数（可选）"},
            "active_n_elec": {"type": "integer", "description": "活性空间电子数（配 active_n_orb）"},
            "points": {"type": "integer", "description": "势能面扫描点数（缺省 15，3-41）"},
            "shots": {"type": "integer", "description": "真机采样数（缺省 1024）"},
            "backend": {"type": "string", "description": "logicalcloud QPU 名（缺省自动选在线真机）"},
            "sampler": {"type": "string", "enum": ["gpu", "lqcloud", "aer"],
                        "description": "gpu=GPU 计算节点态矢量采样（缺省）；lqcloud=逻辑比特云真机；aer=本机离线仿真"},
        },
        "required": ["skill", "molecule"],
    },
}

_CHEMFLOW_RUN_MOLECULE_SPEC = {
    "name": "chemflow_run_molecule",
    "description": (
        "按分子名（h2o/h2/lih/ch4/co2/nh3…，也支持中文如『水』『氨』）用 ChemFlow "
        "原生五-skill 流水线（planner→modeling→design→candidates→critic→report→rules）"
        "**真实完整跑一次轨迹**：PySCF 经典基准(HF/MP2/CCSD/CCSD(T)/FCI) + UCCSD-VQE "
        "真量子线路变分优化 + 势能面(PES)能量曲线 + 成本标度曲线 + 决策报告，并写入"
        "当前租户，供「分子轨迹」页按分子查看。也接受显式 pyscf 坐标。"
        "返回后会给出结果页面位置；必须在回复里告诉用户去『分子轨迹』页看哪一条。"
        "分子单次运行约 1 分钟；n_orb 越大线路越深、耗时越长。"
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "molecule": {
                "type": "string",
                "description": (
                    "分子名（任意常见分子，中英文均可：h2o/水/乙醇/苯/co2…），"
                    "或 pyscf 坐标如 'H 0 0 0; H 0 0 0.74'。未知名字会自动用 RDKit 由 SMILES 生成几何"
                ),
            },
            "smiles": {
                "type": "string",
                "description": (
                    "可选：直接给 SMILES（如乙醇 'CCO'、苯 'c1ccccc1'）。"
                    "当分子名无法识别时，用你已知的 SMILES 传进来即可运行任意分子"
                ),
            },
            "n_orb": {
                "type": "integer",
                "description": (
                    "活性空间轨道数；缺省按**两电子口径**自动选（CAS(2,n)：只取最低 2 个价电子，"
                    "其余电子冻结为闭壳芯，n 受基组容量与轨道上限约束）。"
                    "显式传入则以此为准（仍受可行性夹取）"
                ),
            },
            "force": {
                "type": "boolean",
                "description": (
                    "缺省 false：该用户已有同一分子/参数的轨迹则直接复用（不重跑）。"
                    "true：强制重新计算并覆盖该用户记录"
                ),
            },
            "charge": {"type": "integer", "description": "总电荷（缺省用该分子预置电荷）"},
            "basis": {"type": "string", "description": "基组（缺省 sto-3g）"},
            "active_elec": {
                "type": "integer",
                "description": (
                    "活性电子数；缺省按分子真实价电子数自动取（闭壳单重态）。"
                    "显式传入则以此为准"
                ),
            },
            "resource_profile": {
                "type": "string",
                "enum": ["low", "balanced", "max"],
                "description": (
                    "资源档位：low=压缩到 8 比特/≤400 行列式（最快）；"
                    "balanced=默认，价层取满到 12 比特；max=最多 16 比特（更慢）"
                ),
            },
        },
        "required": ["molecule"],
    },
}

_QCL_RUN_SPEC = {
    "name": "run_qcl",
    "description": (
        "在平台的 QCL 量子化学语言运行时里**真实执行一段 QCL 源码**并返回 stdout/stderr。"
        "QCL 是 Python 内嵌的量子化学 DSL：用 `@qcl.workflow` 装饰器把一个「分子→SCF→"
        "活性空间→FCI/VQE/采样→估计值」的函数写成工作流，`compile(inputs..., device)` 生成 "
        "Plan，`plan.run()` 返回带 provenance 的 Estimate。你必须写**完整可独立运行**的脚本"
        "（含 import qcl、@qcl.workflow 函数、`if __name__=='__main__'` 里的编译与 print），"
        "平台会在独立 Python 3.11 里执行并把 print 的内容原样回传。只引用运行输出里的真实"
        "数值，绝不臆造能量。示例：\n"
        "```python\n"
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
        "```\n"
        "常用原语：qcl.Molecule / qcl.Active / qcl.Cluster.local() / qcl.scf.hf|rhf|uhf /"
        " qcl.dft.rks|uks / qcl.active_space / qcl.fci.solve / qcl.mp2 / qcl.sample(LUCJ) /"
        " qcl.sqd.diagonalize；每个算子都要 `.to(device)`。运行前先给出你对这段程序的意图说明，"
        "运行后按真实输出解读能量/估计值及其 provenance。"
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "code": {
                "type": "string",
                "description": "完整可独立运行的 QCL/Python 源码（含 import qcl 与编译执行逻辑）",
            },
            "timeout_s": {
                "type": "integer",
                "description": "墙钟超时秒数（缺省用平台配置，默认 120s）",
            },
        },
        "required": ["code"],
    },
}


_DISPATCH_AGENT_SPEC = {
    "name": "dispatch_agent",
    "description": (
        "把子任务分派给一个领域专家 Agent 执行完整推理并返回其回复文本"
        "（仅编排助手 orchestrator 可用；专家的产物与任务自动归属当前会话）"
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "agent_id": {"type": "string", "description": "目标专家 Agent id"},
            "instruction": {"type": "string", "description": "给专家的具体指令（含任务上下文）"},
        },
        "required": ["agent_id", "instruction"],
    },
}


class PlatformTools:
    """平台工具的声明与执行（execute 是 Runtime 工具循环的唯一入口）。"""

    def __init__(
        self,
        idgen: IdGenerator,
        tenants: TenantService,
        scheduler: Scheduler,
        tasks: TaskStore,
        hardware_snapshot: HardwareSnapshotFn,
        *,
        dispatcher: DispatcherFn | None = None,
        events: EventBus | None = None,
        chemflow: ChemFlowRuntime | None = None,
        skills: ChemFlowSkills | None = None,
        native: ChemFlowNative | None = None,
        qcl: QclRunner | None = None,
        confirmations: ConfirmationRegistry | None = None,
    ) -> None:
        """``events``（v1.4 §7）：注入总线后 ``emit_artifact`` 产生即推
        ``artifact.created``（前端流式插卡）；None = 本部署不外显（测试
        Rig 缺省，行为与 v1.3 完全一致——产物仍全量随 message.completed）。"""
        self._idgen = idgen
        self._tenants = tenants
        self._scheduler = scheduler
        self._tasks = tasks
        self._hardware_snapshot = hardware_snapshot
        self._dispatcher = dispatcher
        self._events = events
        self._chemflow = chemflow
        self._skills = skills
        self._native = native
        self._qcl = qcl
        #: v1.20：确认闸门（None = 本部署未启用 → request_confirmation 如实报不可用）
        self._confirmations = confirmations

    def bind_dispatcher(self, dispatcher: DispatcherFn) -> None:
        """绑定 dispatch_agent 执行器（AgentRuntime.run_subagent，组装期）。"""
        self._dispatcher = dispatcher

    @staticmethod
    def specs() -> list[dict]:
        """四个平台工具的声明（dict 形态，避免运行时依赖 ToolSpec 类型）。"""
        return [
            _EMIT_ARTIFACT_SPEC,
            _SUBMIT_TASK_SPEC,
            _QUERY_HARDWARE_SPEC,
            _QUERY_TASK_RESULTS_SPEC,
            _DISPATCH_AGENT_SPEC,
            _MOLECULE_BOARD_SPEC,
            _SHOW_MOLECULE_STRUCTURE_SPEC,
            _REQUEST_CONFIRMATION_SPEC,
        ]

    @staticmethod
    def chemflow_specs() -> list[dict]:
        """ChemFlow 子 Agent 专属工具声明（不暴露给其他专家）。"""
        return [
            _CHEMFLOW_CATALOG_SPEC,
            _CHEMFLOW_DRAFT_SPEC,
            _CHEMFLOW_RUN_SPEC,
            _CHEMFLOW_SKILL_LIST_SPEC,
            _CHEMFLOW_SKILL_RUN_SPEC,
            _CHEMFLOW_RUN_MOLECULE_SPEC,
            _QCL_RUN_SPEC,
        ]

    @property
    def chemflow_available(self) -> bool:
        """Qchemflow CLI 是否在当前部署中被发现。"""
        return self._chemflow is not None

    async def execute(self, context: ToolContext, name: str, arguments: str) -> str:
        """执行工具；结果/错误都以 JSON 字符串返回（模型可读、可自纠错）。

        :raises ValidationFailed: 工具名未知（编程错误，非模型可纠错）。
        """
        try:
            args = json.loads(arguments) if arguments.strip() else {}
        except json.JSONDecodeError as exc:
            return json.dumps({"error": "invalid_arguments", "message": str(exc)}, ensure_ascii=False)
        if not isinstance(args, dict):
            return json.dumps({"error": "invalid_arguments", "message": "arguments must be an object"})
        if not context.allows_tool(name) or (
            context.studio_edit_only and name == "open_molecule_board" and args.get("format") != "qcl"
        ):
            return json.dumps({
                "error": "studio_edit_only",
                "message": "用户只要求编写代码。请用 open_molecule_board(format='qcl') 返回源码，等待用户自行运行。",
            }, ensure_ascii=False)
        handlers = {
            "emit_artifact": self._emit_artifact,
            "submit_task": self._submit_task,
            "query_hardware": self._query_hardware,
            "query_task_results": self._query_task_results,
            "dispatch_agent": self._dispatch_agent,
            "open_molecule_board": self._open_molecule_board,
            "show_molecule_structure": self._show_molecule_structure,
            "request_confirmation": self._request_confirmation,
            "chemflow_catalog": self._chemflow_catalog,
            "chemflow_draft": self._chemflow_draft,
            "chemflow_run": self._chemflow_run,
            "chemflow_skill_list": self._chemflow_skill_list,
            "chemflow_skill_run": self._chemflow_skill_run,
            "chemflow_run_molecule": self._chemflow_run_molecule,
            "run_qcl": self._qcl_run,
        }
        handler = handlers.get(name)
        if handler is None:
            raise ValidationFailed(f"unknown tool {name!r}")
        try:
            result = handler(context, args)
            if inspect.isawaitable(result):  # 异步工具（dispatch_agent）
                result = await result
            return json.dumps(result, ensure_ascii=False)
        except QapError as exc:
            # 领域可纠错错误（载荷非法/配额超限/坏 DAG）→ 结构化回给模型
            return json.dumps(
                {"error": exc.code, "message": exc.message}, ensure_ascii=False
            )

    # ---------- 各工具实现 ----------

    def _emit_artifact(self, context: ToolContext, args: dict) -> dict:
        """构造并校验 Artifact，挂到运行上下文（§6：非法载荷生成侧拒绝）。

        v1.4 §7：注入总线时**产生即推** ``artifact.created``（载荷
        conversation_id/message_id/artifact）——前端流式插卡，无需等
        message.completed；completed 帧仍全量携带（既有事件不变）。
        """
        envelope = args.get("artifact")
        if not isinstance(envelope, dict):
            raise ValidationFailed("emit_artifact requires an 'artifact' object")
        artifact = Artifact(
            id=self._idgen.next("a"),
            type=str(envelope.get("type", "")),
            title=str(envelope.get("title", "")),
            payload=envelope.get("payload", {}),
        )
        context.pending_artifacts.append(artifact)
        if self._events is not None:
            self._events.publish(
                "artifact.created",
                {
                    "conversation_id": context.conversation_id,
                    "message_id": context.message_id,
                    "artifact": artifact.model_dump(),
                },
                conversation_id=context.conversation_id,
            )
        return {"artifact_id": artifact.id, "type": artifact.type}

    def fork_artifact(self, artifact: Artifact) -> Artifact:
        """把既有 artifact 复制成一张新 id 的卡片（payload 原样，不改动原卡）。

        用于 Runtime 的卡片收敛（v1.22）：重复请求同一分子结果时，把历史里
        的「计算结果 / 代码」卡片补挂到当前消息（不能复用旧 id——a-* 全局唯一）。
        """
        return artifact.model_copy(update={"id": self._idgen.next("a")})

    def record_molecule_artifact(
        self,
        context: ToolContext,
        *,
        fmt: str,
        content: str,
        label: str = "",
        energy_hartree: float | None = None,
        run_id: str | None = None,
        protein: dict | None = None,
    ) -> Artifact:
        """把一次画板推送落成 ``molecule`` 产物（对话内嵌结果卡片用）。

        产物随 assistant 消息持久化 → 刷新后卡片仍在；对话流里不再自动
        跳转分子画板，而是由这张卡片上的按钮「查看分子画板详细报告」进入。
        ``protein``（可选）：蛋白质卡片元数据 {pdb_id, name, atoms, residues, chains}。
        """
        payload: dict = {
            "format": fmt,
            "content": content,
            "label": label,
            "energy_hartree": energy_hartree,
            "run_id": run_id,
        }
        if protein is not None:
            payload["protein"] = protein
        artifact = Artifact(
            id=self._idgen.next("a"),
            type="molecule",
            title=label or "分子结构",
            payload=payload,
        )
        context.pending_artifacts.append(artifact)
        return artifact

    @staticmethod
    def _coords_to_xyz(coords: str, label: str) -> str:
        """把 PySCF 坐标串（``"H 0 0 0; H 0 0 0.74"``）转成标准 XYZ 文本。"""
        atoms = [
            chunk.strip()
            for chunk in str(coords or "").replace(";", "\n").splitlines()
            if chunk.strip()
        ]
        if not atoms:
            return ""
        return f"{len(atoms)}\n{label}\n" + "\n".join(atoms)

    def record_chemflow_molecule_card(
        self,
        context: ToolContext,
        *,
        coords: str,
        label: str,
        energy_hartree: float | None = None,
        run_id: str | None = None,
    ) -> Artifact | None:
        """ChemFlow / QCL 等「涉及分子」的操作 → 对话内分子结构卡片（xyz）。"""
        content = self._coords_to_xyz(coords, label or "分子结构")
        if not content:
            return None
        energy: float | None = None
        if isinstance(energy_hartree, (int, float)) and math.isfinite(float(energy_hartree)):
            energy = float(energy_hartree)
        return self.record_molecule_artifact(
            context,
            fmt="xyz",
            content=content,
            label=label or "分子结构",
            energy_hartree=energy,
            run_id=run_id,
        )

    def record_result_artifact(
        self,
        context: ToolContext,
        *,
        label: str,
        kind: str = "chemflow",
        status: str = "ok",
        metrics: list[dict] | None = None,
        energy_hartree: float | None = None,
        run_id: str | None = None,
        notes: list[str] | None = None,
        lines: list[str] | None = None,
    ) -> Artifact:
        """计算结果卡片（artifact.type='result'）：能量/收敛/线路等结构化指标。

        对话里「分子结构卡片 + 计算结果卡片 + 代码卡片」三张并列出现；
        只放真实计算出来的数字（None 就不展示），不编造。
        """
        energy: float | None = None
        if isinstance(energy_hartree, (int, float)) and math.isfinite(float(energy_hartree)):
            energy = float(energy_hartree)
        artifact = Artifact(
            id=self._idgen.next("a"),
            type="result",
            title=label or "计算结果",
            payload={
                "label": label or "计算结果",
                "kind": kind,
                "status": status,
                "energy_hartree": energy,
                "metrics": list(metrics or []),
                "notes": list(notes or []),
                "lines": list(lines or []),
                "run_id": run_id,
            },
        )
        context.pending_artifacts.append(artifact)
        return artifact

    def record_code_artifact(
        self,
        context: ToolContext,
        *,
        code: str,
        label: str = "",
        language: str = "python",
        caption: str = "",
        run_id: str | None = None,
    ) -> Artifact:
        """代码卡片（artifact.type='code'）：本次分子计算用到的/可复现的代码。"""
        artifact = Artifact(
            id=self._idgen.next("a"),
            type="code",
            title=label or "代码",
            payload={
                "label": label or "代码",
                "language": language,
                "code": code,
                "caption": caption,
                "run_id": run_id,
            },
        )
        context.pending_artifacts.append(artifact)
        return artifact

    def _open_molecule_board(self, context: ToolContext, args: dict) -> dict:
        """把结构/QCL 内容推给前端分子画板（SSE ``studio.inject``）。

        仅做格式与大小校验；真正的解析在浏览器端（QCL 静态解析 / 结构文件
        解析 + Ketcher），因此这里不产生计算、也不需要落库。
        """
        fmt = str(args.get("format") or "").strip().lower()
        content = args.get("content")
        if fmt not in _STUDIO_FORMATS:
            raise ValidationFailed(
                "open_molecule_board requires format in "
                + "/".join(sorted(_STUDIO_FORMATS))
            )
        if not isinstance(content, str) or not content.strip():
            raise ValidationFailed("open_molecule_board requires non-empty 'content'")
        size = len(content.encode("utf-8"))
        if size > _STUDIO_MAX_BYTES:
            raise ValidationFailed(
                f"open_molecule_board content too large ({size} bytes > {_STUDIO_MAX_BYTES})"
            )
        if fmt == "qcl":
            normalized = normalize_pseudo_qcl(content)
            if normalized is not None:
                content = normalized
            if "qcl.Molecule" not in content:
                raise ValidationFailed(
                    "QCL 源码里没有 qcl.Molecule(...)，画板无法解析。请使用真实的 Qchemflow "
                    "QCL 语法，例如：\n"
                    "import qcl\n\n"
                    "# 可选 workflow\n"
                    "mol = qcl.Molecule('H 0 0 0; H 0 0 0.74', 'sto-3g')\n"
                    "不要使用 `molecule X { atoms { ... } }` 这类自定义块语法。"
                )
        label = args.get("label")
        label = str(label).strip() if isinstance(label, str) else ""
        delivered = False
        if self._events is not None:
            self._events.publish(
                "studio.inject",
                {
                    "conversation_id": context.conversation_id,
                    "message_id": context.message_id,
                    "format": fmt,
                    "content": content,
                    "label": label or None,
                },
                conversation_id=context.conversation_id,
            )
            delivered = True
        energy_raw = args.get("energy_hartree")
        energy: float | None = None
        if energy_raw not in (None, ""):
            try:
                energy = float(energy_raw)
            except (TypeError, ValueError) as exc:
                raise ValidationFailed("energy_hartree must be a finite number") from exc
            if not math.isfinite(energy):
                raise ValidationFailed("energy_hartree must be a finite number")
        run_raw = args.get("run_id")
        run_id = run_raw.strip() if isinstance(run_raw, str) and run_raw.strip() else None
        if delivered:
            context.studio_injected = True
            if fmt in ("qcl", "py", "python"):
                # 源码不是分子结构：不能落成「分子」占位卡；有能量时只出计算结果卡。
                if energy is not None:
                    title = label or "计算结果"
                    if "计算结果" not in title:
                        title = f"{title} 计算结果"
                    self.record_result_artifact(
                        context,
                        label=title,
                        energy_hartree=energy,
                        run_id=run_id,
                    )
                else:
                    self.record_code_artifact(
                        context,
                        code=content,
                        label=label,
                        language="qcl" if fmt == "qcl" else "python",
                        run_id=run_id,
                    )
            else:
                self.record_molecule_artifact(
                    context,
                    fmt=fmt,
                    content=content,
                    label=label,
                    energy_hartree=energy,
                    run_id=run_id,
                )
        return {
            "ok": True,
            "format": fmt,
            "bytes": size,
            "delivered": delivered,
            "content": content,
        }

    async def _show_molecule_structure(self, context: ToolContext, args: dict) -> dict:
        """按名字/化学式/SMILES/蛋白名/PDB ID 解析结构 → 对话内结构卡片（不真跑计算）。"""
        query = str(args.get("molecule") or args.get("query") or "").strip()
        label_arg = str(args.get("label") or "").strip()
        if not query:
            raise ValidationFailed(
                "show_molecule_structure requires 'molecule' (name / formula / SMILES / PDB ID)"
            )

        # 1) 蛋白质（中文/英文别名 或 PDB ID）→ 从 RCSB PDB 取真实结构（pdb 格式卡片）
        protein = protein_db.lookup_protein(query)
        if protein is not None:
            pdb_id, protein_name = protein
            try:
                raw_pdb = await protein_db.fetch_pdb(pdb_id)
            except Exception as exc:  # noqa: BLE001 - 网络/条目失败如实回给模型
                raise ValidationFailed(
                    f"无法获取蛋白质 {query!r} 的结构（PDB {pdb_id}）：{exc}"
                ) from exc
            pdb_text, stats = protein_db.prepare_pdb(raw_pdb)
            name = protein_name or str(stats.get("title") or "") or pdb_id
            label = label_arg or f"{name}（PDB {pdb_id}）"
            meta = {
                "pdb_id": pdb_id,
                "name": name,
                "atoms": int(stats.get("atoms") or 0),
                "residues": int(stats.get("residues") or 0),
                "chains": list(stats.get("chains") or []),
                "truncated": bool(stats.get("truncated")),
            }
            art = self.record_molecule_artifact(
                context, fmt="pdb", content=pdb_text, label=label, protein=meta
            )
            return {
                "ok": True,
                "kind": "protein",
                "pdb_id": pdb_id,
                "label": label,
                "atoms": meta["atoms"],
                "residues": meta["residues"],
                "chains": meta["chains"],
                "source": f"RCSB PDB {pdb_id}",
                "artifact_id": art.id,
                "note": (
                    "已在对话中给出该蛋白质的结构卡片（3D 卡通渲染 + 残基/链/原子数）。"
                    "其它蛋白可给 PDB ID（如 1HHO 血红蛋白）或英文名。"
                ),
            }

        # 2) 小分子：内置精确几何 → 坐标串 → RDKit（名字/SMILES）→ SMILES 兜底
        coords = ""
        formula = ""
        source = ""
        preset = resolve_preset(query)
        if preset is not None:
            canonical, coords, _charge, _ = preset
            formula = canonical
            source = "curated equilibrium geometry"
        elif is_coordinate_spec(query):
            coords = query
            source = "user-provided coordinates"
        else:
            if self._native is None:
                raise ValidationFailed(
                    "ChemFlow geometry runtime is unavailable; cannot resolve structure"
                )
            geo = await self._native.geometry(name=query)
            if not geo.get("ok"):
                alt = await self._native.geometry(smiles=query)
                if alt.get("ok"):
                    geo = alt
            if not geo.get("ok"):
                raise ValidationFailed(
                    str(geo.get("error") or f"无法解析分子 {query!r}")
                    + "；可改用 SMILES（如 'CCO' 表示乙醇）或直接给 pyscf 坐标。"
                )
            coords = str(geo.get("atoms") or "")
            formula = str(geo.get("formula") or geo.get("name") or query)
            source = str(geo.get("source") or "")
        if not coords.strip():
            raise ValidationFailed(f"无法解析分子 {query!r} 的结构")
        label = label_arg or formula or query
        art = self.record_chemflow_molecule_card(context, coords=coords, label=label)
        return {
            "ok": True,
            "kind": "molecule",
            "formula": formula or label,
            "atoms": self._atom_count(coords),
            "source": source,
            "artifact_id": art.id if art is not None else None,
            "note": "已在对话中给出该分子的结构卡片；点卡片上的『查看分子画板详细报告』可进画板。",
        }

    async def _request_confirmation(self, context: ToolContext, args: dict) -> dict:
        """人在回路确认闸门（v1.20）：发 SSE 并等待用户「确认 / 取消」。

        返回结构化结果供模型决策：
        - decision=confirm → ``{'confirmed': True}``，Runtime 继续工具循环；
        - decision=cancel/timeout → 置 ``context.cancelled_by_user = True``，
          Runtime 立即停止工具循环（不再执行后续计算）。
        本部署未接入确认通道（例如测试 Rig 缺省）时如实报错，而不是假装确认。
        """
        question = str(args.get("question") or "").strip()
        if not question:
            raise ValidationFailed("request_confirmation requires a non-empty 'question'")
        summary = str(args.get("summary") or "").strip()
        if self._confirmations is None:
            return {
                "error": "confirmation_unavailable",
                "message": "当前部署未启用用户确认通道，无法请求确认。",
            }
        outcome = await self._confirmations.request(
            conversation_id=context.conversation_id,
            message_id=context.message_id,
            question=question,
            summary=summary,
        )
        if outcome.confirmed:
            return {
                "confirmation_id": outcome.id,
                "decision": outcome.decision,
                "confirmed": True,
                "message": "用户已确认，可以继续执行。",
            }
        context.cancelled_by_user = True
        return {
            "confirmation_id": outcome.id,
            "decision": outcome.decision,
            "confirmed": False,
            "message": (
                "用户已取消，请立即停止后续计算（不要提交任务/产物），"
                "并向用户简短说明已取消。"
                if outcome.decision == "cancel"
                else "用户未在时限内确认，已按取消处理，请停止后续计算。"
            ),
        }

    def _submit_task(self, context: ToolContext, args: dict) -> dict:
        """构建 DAG 任务：配额登记 → 入库 → 调度（QuotaError 结构化返回）。"""
        specs_raw = args.get("steps")
        if not isinstance(specs_raw, list) or not specs_raw:
            raise ValidationFailed("submit_task requires a non-empty 'steps' array")
        specs = [StepSpec.model_validate(item) for item in specs_raw]
        validate_step_specs(specs)
        task = Task(
            id=self._tasks.next_id(context.tenant_id),
            conversation_id=context.conversation_id,
            tenant_id=context.tenant_id,
            name=str(args.get("name") or "未命名任务"),
            steps=build_steps(specs, self._idgen),
            created_at=utcnow_iso(),
        )
        # v1.3 记录提交深度：dispatch 子运行内提交的任务，其 agent 步
        # 不可再分派（"一次一层"）；见 scheduler 绑定的 agent 步执行器。
        task._submit_depth = context.dispatch_depth
        # v1.4 记录消息锚点：quantum 步自动 emit 的 counts artifact 经此
        # 定位归属消息（SSE artifact.created 与消息产物列表回写）。
        task._message_id = context.message_id
        self._tenants.register_task(context.tenant_id, task.id)  # 超配额 → QuotaError
        self._tasks.add(task)
        self._scheduler.submit(task, agent_id=context.agent_id)
        # v1.3 subtask_id 挂接：agent 步执行期间提交的任务自动挂到该步
        # （运行时上下文，一次一层；scope 外的提交不挂接）。
        dispatch_step = current_dispatch_step()
        if dispatch_step is not None:
            dispatch_step.subtask_id = task.id
        return {"task_id": task.id, "step_count": len(task.steps)}

    def _query_hardware(self, context: ToolContext, args: dict) -> dict:
        """全量节点与分配（§10 第 4 条的 Agent 侧视角）。"""
        nodes = [node.model_dump() for node in self._hardware_snapshot()]
        return {"nodes": nodes}

    def _query_task_results(self, context: ToolContext, args: dict) -> dict:
        """查询任务真实结果（v1.5：闭环读回真实计数，杜绝编造）。

        返回 task 快照 + 每步执行细节；quantum 步的真实计数缓存在
        step.workload["counts"]（cloud runner 完成时写入，运行时态不序列化，
        但本工具读取的是同一 Task 对象）；classical 节点执行结果位于
        step.workload["result"]，以 execution 原样返回。跨租户任务 →
        NotFound（404 语义）。
        """
        task_id = args.get("task_id")
        if not isinstance(task_id, str) or not task_id.strip():
            raise ValidationFailed("query_task_results requires a 'task_id' string")
        task = self._tasks.get(task_id.strip(), context.tenant_id)
        steps = []
        for step in task.steps:
            workload = step.workload or {}
            execution = workload.get("result")
            steps.append({
                "id": step.id,
                "name": step.name,
                "kind": step.kind,
                "status": step.status,
                "node_id": step.node_id,
                "node_exec": workload.get("node_exec"),
                "cloud_job_id": step.cloud_job_id,
                "duration_ms": step.duration_ms,
                "detail": step.detail,
                # 失败原因（如 HTTP 402 余额不足）：此前遗漏导致"错误详情为空"，
                # agent/前端只看到空 detail 看不到根因。显式回传服务端消息。
                "error": step.error,
                "execution": execution if isinstance(execution, dict) else None,
                "counts": workload.get("counts"),
            })
        return {
            "task_id": task.id,
            "name": task.name,
            "status": task.status,
            "steps": steps,
        }

    async def _dispatch_agent(self, context: ToolContext, args: dict) -> dict:
        """dispatch_agent（§8 v1.1）：orchestrator 独占的专家分派。"""
        agent_id = str(args.get("agent_id") or "").strip()
        instruction = str(args.get("instruction") or "").strip()
        if not agent_id or not instruction:
            return {
                "error": "invalid_arguments",
                "message": "dispatch_agent requires 'agent_id' and 'instruction'",
            }
        if context.agent_id != ORCHESTRATOR_ID or context.dispatch_depth >= 1:
            return {
                "error": "dispatch_denied",
                "message": (
                    "dispatch_agent 仅编排助手 orchestrator 可用，且专家不能再分派"
                    "（嵌套深度=1）"
                ),
            }
        if self._dispatcher is None:  # 组装缺位（单测 Rig 未绑定时）防御
            return {
                "error": "dispatch_unavailable",
                "message": "dispatch_agent is not wired in this deployment",
            }
        return await self._dispatcher(context, agent_id, instruction)

    # ---------- ChemFlow 执行工具 ----------

    def _require_chemflow(self, context: ToolContext) -> ChemFlowRuntime:
        """只允许 chemflow 子 Agent 调用 Qchemflow 执行桥。"""
        if context.agent_id != CHEMFLOW_AGENT_ID:
            raise ValidationFailed("ChemFlow tools are only available to the chemflow agent")
        if self._chemflow is None:
            raise ValidationFailed(
                "ChemFlow CLI is unavailable; run "
                "bundled_plugins/chemflow/bootstrap-runtime.sh or configure "
                "[chemflow].command"
            )
        return self._chemflow

    async def _chemflow_catalog(self, context: ToolContext, _args: dict) -> dict:
        """返回 Qchemflow 应用目录。"""
        return await self._require_chemflow(context).catalog()

    async def _chemflow_draft(self, context: ToolContext, args: dict) -> dict:
        """生成未签名任务草稿（人类仍需带外签名）。"""
        runner = self._require_chemflow(context)
        return await runner.draft(
            self._idgen.next("run"),
            str(args.get("app_id") or ""),
            inputs=args.get("inputs"),
            parameters=args.get("parameters"),
            example=args.get("example") is True,
        )

    async def _chemflow_run(self, context: ToolContext, args: dict) -> dict:
        """运行人类已签名的任务并读回真实结果。"""
        runner = self._require_chemflow(context)
        task_file = str(args.get("task_file") or "").strip()
        public_key_file = str(args.get("public_key_file") or "").strip()
        if not task_file or not public_key_file:
            raise ValidationFailed(
                "chemflow_run requires 'task_file' and 'public_key_file'"
            )
        return await runner.run_signed(
            self._idgen.next("run"), task_file, public_key_file
        )

    # ---------- ChemFlow 技能执行（真机 + 轨迹） ----------

    def _require_skills(self, context: ToolContext) -> ChemFlowSkills:
        """只允许 chemflow 子 Agent 调用技能执行器。"""
        if context.agent_id != CHEMFLOW_AGENT_ID:
            raise ValidationFailed(
                "ChemFlow skill tools are only available to the chemflow agent"
            )
        if self._skills is None:
            raise ValidationFailed(
                "ChemFlow skills runtime is unavailable; run "
                "bundled_plugins/chemflow/bootstrap-runtime.sh"
            )
        return self._skills

    def _chemflow_skill_list(self, context: ToolContext, _args: dict) -> dict:
        """列出可执行技能。"""
        skills = self._require_skills(context)
        return {
            "skills": skills.skills(),
            "qpu_available": skills.has_qpu,
        }

    async def _chemflow_skill_run(self, context: ToolContext, args: dict) -> dict:
        """在 logicalcloud 真机上跑一次技能并写入轨迹。"""
        skills = self._require_skills(context)
        skill_id = str(args.get("skill") or "").strip()
        molecule = str(args.get("molecule") or "").strip()
        if not skill_id or not molecule:
            raise ValidationFailed("chemflow_skill_run requires 'skill' and 'molecule'")
        summary = await skills.run(
            run_id=self._idgen.next("run"),
            tenant_id=context.tenant_id,
            skill_id=skill_id,
            molecule=molecule,
            basis=str(args.get("basis") or "sto-3g"),
            charge=int(args.get("charge") or 0),
            spin=int(args.get("spin") or 0),
            active_n_orb=args.get("active_n_orb"),
            active_n_elec=args.get("active_n_elec"),
            points=int(args.get("points") or 15),
            shots=int(args.get("shots") or 1024),
            backend=(str(args["backend"]) if args.get("backend") else None),
            sampler=str(args.get("sampler") or "gpu"),
        )
        # 「涉及分子」即有结构卡片：成功/失败都挂该分子的结构卡片（能量有则带出）
        if isinstance(summary, dict) and summary.get("molecule"):
            self.record_chemflow_molecule_card(
                context,
                coords=str(summary.get("molecule")),
                label=str(summary.get("formula") or "分子结构"),
                energy_hartree=summary.get("measured_energy_hartree"),
                run_id=str(summary.get("run_id")) if summary.get("run_id") else None,
            )
        return summary

    # ---------- ChemFlow 原生五-skill 分子轨迹（公网一句话触发） ----------

    def _require_native(self, context: ToolContext) -> ChemFlowNative:
        """只允许 chemflow 子 Agent 调用原生按分子流水线。"""
        if context.agent_id != CHEMFLOW_AGENT_ID:
            raise ValidationFailed(
                "chemflow_run_molecule is only available to the chemflow agent"
            )
        if self._native is None:
            raise ValidationFailed(
                "ChemFlow native runtime is unavailable; run "
                "bundled_plugins/chemflow/bootstrap-runtime.sh"
            )
        return self._native

    async def _qcl_run(self, context: ToolContext, args: dict) -> dict:
        """在平台 QCL 运行时里执行 Agent 写的 QCL 源码（仅 chemflow 子 Agent 可用）。"""
        qcl = self._require_qcl(context)
        code = str(args.get("code") or "")
        if not code.strip():
            raise ValidationFailed("run_qcl requires non-empty 'code'")
        timeout_raw = args.get("timeout_s")
        timeout_s = float(timeout_raw) if timeout_raw not in (None, "") else None
        result = await qcl.run(code, timeout_s=timeout_s)
        ok = bool(result.get("ok"))
        # 附带「在哪看」提示：失败时帮助模型自纠（读 stderr 改代码重跑）
        if not ok:
            result["hint"] = (
                "QCL 执行未成功：请阅读 stderr（如缺 .to(device)、算子名错误、"
                "活性空间/基组不匹配），修正 code 后再次调用 run_qcl；不要臆造结果。"
            )

        # 三张卡片：结构（能静态取到 qcl.Molecule 坐标才出）→ 计算结果 → 代码
        if ok:
            atoms, _basis = extract_qcl_molecule(code)
            if atoms and is_coordinate_spec(atoms):
                label = "QCL 分子"
                try:
                    from qap.agents.chemflow_skills import molecule_formula

                    label = molecule_formula(atoms, 0) or label
                except Exception:  # noqa: BLE001 - 化学式仅是卡片标题，算不出就用默认
                    pass
                self.record_chemflow_molecule_card(context, coords=atoms, label=label)

        stdout = str(result.get("stdout") or "")
        stderr = str(result.get("stderr") or "")
        lines = [line for line in stdout.splitlines() if line.strip()]
        if not lines and stderr:
            lines = [line for line in stderr.splitlines() if line.strip()]
        metrics: list[dict] = [
            {"label": "状态", "value": "成功" if ok else ("超时" if result.get("timed_out") else "失败")},
        ]
        if result.get("returncode") is not None:
            metrics.append({"label": "退出码", "value": result.get("returncode")})
        if result.get("elapsed_s") is not None:
            metrics.append({"label": "耗时", "value": f"{float(result.get('elapsed_s')):.3f}", "unit": "s"})
        card = self.record_result_artifact(
            context,
            label="QCL 计算结果",
            kind="qcl",
            status="ok" if ok else "failed",
            metrics=metrics,
            lines=[line[:400] for line in lines[:40]],
            notes=["运行输出见下方 stdout 摘要。"] if ok else ["执行失败，stderr 摘要见下方。"],
        )
        # 代码与结果按同一编号回放，图表不依赖卡片的 40 行摘要或消息排列顺序。
        run_id = f"qcl-{card.id}"
        card.payload.update(run_id=run_id, stdout=stdout, stderr=stderr,
                            elapsed_s=result.get("elapsed_s"), timed_out=result.get("timed_out", False))
        self.record_code_artifact(
            context,
            code=code,
            run_id=run_id,
            label="QCL 代码",
            language="qcl",
            caption="本次实际执行的 QCL 源码，可在分子画板查看并重新运行。",
        )
        return result

    def _require_qcl(self, context: ToolContext) -> QclRunner:
        """只允许 chemflow 子 Agent 调用 QCL 语言执行。"""
        if context.agent_id != CHEMFLOW_AGENT_ID:
            raise ValidationFailed("run_qcl is only available to the chemflow agent")
        if self._qcl is None:
            raise ValidationFailed(
                "QCL runtime is unavailable; build it with maturin for the Qchemflow "
                "checkout (see README 'QCL 量子化学语言') and set [chemflow].qcl_python"
            )
        return self._qcl

    @staticmethod
    def _atom_count(coords: str) -> int:
        parts = []
        for chunk in coords.replace(";", "\n").splitlines():
            if chunk.strip():
                parts.append(chunk)
        return len(parts)

    @staticmethod
    def _analysis_scope(n_atoms: int | None) -> tuple[int, bool, bool, bool, str]:
        """按原子数决定 PES/成本扫描规模（含是否算全空间 FCI），避免大分子卡住。

        返回 (scan_points, run_scan, run_cost_scan, compute_fci, scope_note)。
        FCI 决定子数随轨道数指数增长，是 PES 扫描的主要耗时来源；大体系改为
        只算 HF/CCSD(T) 得到真实曲线（fci 置空），或直接跳过以尽快返回。
        """
        n = n_atoms or 0
        if n <= 4:
            return 7, True, True, True, "full (7-point PES with FCI + cost scan)"
        if n <= 6:
            return 5, True, True, False, "PES (5-point, HF/CCSD(T)) + cost scan"
        if n <= 10:
            return 3, True, False, False, "PES (3-point, HF/CCSD(T))，成本扫描已跳过"
        return 0, False, False, False, (
            "VQE/sampling/decision only（体系较大，PES/成本扫描已跳过以保证可运行）"
        )

    @staticmethod
    def _id_slug(text: str) -> str:
        """把化学式/名字压成 run_id 用的 ASCII slug（下角标→数字，去非字母数字）。"""
        table = str.maketrans("₀₁₂₃₄₅₆₇₈₉", "0123456789")
        slug = text.translate(table).lower()
        return "".join(ch for ch in slug if ch.isalnum() or ch in "-_")

    @staticmethod
    def _trajectory_view(run_id: str) -> dict:
        """构造「在哪看」定位信息（前端 hash 深链 + 页面指引）。"""
        base = os.environ.get("QAP_PUBLIC_BASE_URL", "").strip().rstrip("/")
        hash_path = f"#/trajectories?run={run_id}"
        return {
            "page": "trajectories",
            "run_id": run_id,
            "hash": hash_path,
            "url": f"{base}/{hash_path}" if base else None,
            "instructions": (
                "打开页面顶栏右侧『分子轨迹』按钮（或用上方链接），"
                "左侧选择该分子分组，右侧切换变体；详情分 6 个标签页："
                "流水线阶段 / 能量结果 / VQE 量子线路 / 成本标度 / 真机运行(QPU) / 决策报告。"
            ),
        }

    async def _chemflow_run_molecule(self, context: ToolContext, args: dict) -> dict:
        """按分子触发 ChemFlow 原生五-skill 流水线（按用户缓存，未命中才真跑）。"""
        import hashlib

        native = self._require_native(context)
        spec_raw = str(args.get("molecule") or "").strip()
        smiles_arg = str(args.get("smiles") or "").strip()
        if not spec_raw and not smiles_arg:
            raise ValidationFailed("chemflow_run_molecule requires 'molecule' or 'smiles'")
        force = args.get("force") is True
        charge_arg = args.get("charge")
        basis = str(args.get("basis") or "sto-3g")
        req_elec = args.get("active_elec")
        req_elec = int(req_elec) if req_elec not in (None, "") else None
        profile = str(args.get("resource_profile") or "").strip().lower() or None
        req_orb = args.get("n_orb")
        req_orb = int(req_orb) if req_orb not in (None, "") else None

        # 1) 解析结构（坐标 / 后端预置 / RDKit 由名字或 SMILES 生成）
        coords: str
        canonical: str
        charge: int
        max_orb: int
        geom_source: str
        n_atoms: int | None = None

        def _run_id(identity: str, orb: int, ch: int, elec: int | None = None) -> str:
            tag = "" if ch == 0 else (f"_q{'p' if ch > 0 else 'm'}{abs(ch)}")
            slug = basis.lower().replace("-", "").replace("_", "")
            suffix = "" if basis == "sto-3g" else f"_{slug}"
            # 电子数也进 run_id：活性空间口径变化后不会命中旧的 2e 缓存记录
            ecore = f"e{elec}" if elec is not None else ""
            return f"{identity}{tag}_n{orb}{ecore}{suffix}"

        if spec_raw and is_coordinate_spec(spec_raw):
            from qap.agents.chemflow_skills import molecule_formula

            coords = spec_raw
            charge = int(charge_arg or 0)
            formula = molecule_formula(spec_raw, charge)
            canonical = self._id_slug(formula or "custom")
            max_orb = 6
            geom_source = "user-provided coordinates"
        else:
            preset = resolve_preset(spec_raw) if spec_raw else None
            if preset is not None:
                canonical, coords, preset_charge, max_orb = preset
                charge = int(charge_arg) if charge_arg is not None else preset_charge
                geom_source = "curated equilibrium geometry"
            else:
                geo = await native.geometry(
                    name=spec_raw or None,
                    smiles=smiles_arg or None,
                    charge=int(charge_arg or 0),
                )
                if not geo.get("ok"):
                    raise ValidationFailed(
                        str(geo.get("error") or "无法解析分子结构；请提供 smiles 或 pyscf 坐标")
                    )
                coords = str(geo.get("atoms") or "").strip()
                if not coords:
                    raise ValidationFailed("几何解析未返回坐标")
                canonical = self._id_slug(str(geo.get("formula") or ""))
                if not canonical:
                    # 无化学式时退回坐标解析出的化学式，再退回坐标哈希
                    try:
                        from qap.agents.chemflow_skills import molecule_formula

                        canonical = self._id_slug(
                            molecule_formula(coords, int(charge_arg or 0)) or "")
                    except Exception:
                        canonical = ""
                if not canonical:
                    canonical = str(geo.get("name") or "")
                    canonical = self._id_slug(canonical) or (
                        "mol_" + hashlib.sha1(coords.encode()).hexdigest()[:8])
                charge = int(geo.get("charge") if charge_arg is None else charge_arg or 0)
                n_atoms = geo.get("n_atoms")
                derived = 4 if (n_atoms is None or n_atoms <= 8) else (3 if n_atoms <= 14 else 2)
                max_orb = derived
                geom_source = str(geo.get("source") or "generated geometry")

        # 活性空间：缺省**两电子口径**（CAS(2,n)，其余电子冻结为芯），
        # QAP_CHEMFLOW_ACTIVE_MODE=valence 可切回按真实价电子数；
        # 受比特预算/基组容量与行列式上限约束；用户显式传参优先。
        from qap.agents.chemflow_active import choose_active_space

        try:
            active = choose_active_space(
                coords, charge, basis=basis,
                request_elec=req_elec, request_orb=req_orb,
                profile=profile,
            )
        except Exception as exc:  # noqa: BLE001 - 元素表不支持等
            raise ValidationFailed(f"无法为该分子确定活性空间：{exc}") from exc
        active_elec = int(active["n_elec"])
        n_orb = int(active["n_orb"])
        run_id = _run_id(canonical, n_orb, charge, active_elec)
        n_atoms_count = n_atoms if n_atoms is not None else self._atom_count(coords)
        (scan_points, run_scan, run_cost_scan,
         scan_compute_fci, scope_note) = self._analysis_scope(n_atoms_count)

        # 2) 按用户缓存：已有同一记录则直接复用（不同用户目录天然隔离）
        if not force:
            existing = native.find_run(context.tenant_id, run_id)
            if existing is not None:
                out = self._molecule_result(existing, run_id, geom_source,
                                            status="cached",
                                            n_orb_note=self._orb_note(req_orb, n_orb, active))
                self.record_chemflow_molecule_card(
                    context, coords=coords, label=str(out.get("formula") or "分子结构"),
                    energy_hartree=(existing.get("vqe") or {}).get("vqe_energy"),
                    run_id=run_id,
                )
                self._record_chemflow_side_cards(
                    context, rec=existing, out=out, coords=coords, charge=charge,
                    basis=basis, active=active, run_id=run_id, status="cached",
                )
                return out

        # 3) 未命中 → 真实运行
        try:
            rec = await asyncio.wait_for(
                native.run_molecule(
                    tenant_id=context.tenant_id,
                    run_id=run_id,
                    molecule=coords,
                    charge=charge,
                    basis=basis,
                    active_elec=active_elec,
                    active_orb=n_orb,
                    active_provenance=str(active.get("provenance") or ""),
                    scan_points=scan_points,
                    run_scan=run_scan,
                    run_cost_scan=run_cost_scan,
                    scan_compute_fci=scan_compute_fci,
                ),
                timeout=300.0,  # 单分子硬超时：5 分钟
            )
        except asyncio.TimeoutError:
            return {
                "status": "timeout",
                "run_id": run_id,
                "message": (
                    "该分子本次运行超时（>300s，五分钟硬上限），未写入半成品轨迹。"
                    "可改用 resource_profile=low（压缩活性空间到 8 比特）或更小分子后重试。"
                ),
                "view": self._trajectory_view(run_id),
            }
        out = self._molecule_result(rec, run_id, geom_source, status="ok",
                                    n_orb_note=self._orb_note(req_orb, n_orb, active))
        out["analysis_scope"] = scope_note
        self.record_chemflow_molecule_card(
            context, coords=coords, label=str(out.get("formula") or "分子结构"),
            energy_hartree=(rec.get("vqe") or {}).get("vqe_energy"),
            run_id=run_id,
        )
        self._record_chemflow_side_cards(
            context, rec=rec, out=out, coords=coords, charge=charge, basis=basis,
            active=active, run_id=run_id, status="ok",
        )
        return out

    def _record_chemflow_side_cards(
        self,
        context: ToolContext,
        *,
        rec: dict,
        out: dict,
        coords: str,
        charge: int,
        basis: str,
        active: dict | None,
        run_id: str,
        status: str,
    ) -> None:
        """一次分子计算 → 「结构卡片」之外再落「计算结果卡片」+「代码卡片」。"""
        vqe = rec.get("vqe") or {}
        sampling = vqe.get("sampling") or {}
        formula = str(out.get("formula") or rec.get("formula") or "分子")
        act = active or rec.get("active") or {}
        active_elec = int(act.get("n_elec") or 0)
        n_orb = int(act.get("n_orb") or 0)

        metrics: list[dict] = []

        def add(label: str, value: object, unit: str = "") -> None:
            if value is None or value == "":
                return
            metrics.append({"label": label, "value": value, "unit": unit})

        add("分子式", formula)
        add("基组", str(rec.get("basis") or basis or ""))
        if active_elec and n_orb:
            add("活性空间", f"{active_elec}e/{n_orb}o")
        add("VQE 能量", _fmt_ha(vqe.get("vqe_energy")), "Ha")
        add("FCI 参考", _fmt_ha(vqe.get("fci_energy")), "Ha")
        add("HF 能量", _fmt_ha(vqe.get("hf_energy")), "Ha")
        ratio = vqe.get("correlation_recovered")
        if isinstance(ratio, (int, float)) and math.isfinite(float(ratio)):
            add("相关能回收", f"{float(ratio) * 100:.2f}%")
        if vqe.get("converged") is not None:
            add("收敛", "是" if vqe.get("converged") else "否")
        add("量子比特", vqe.get("n_qubits"))
        add("线路门数", vqe.get("n_gates"))
        add("采样能量", _fmt_ha(sampling.get("measured_energy_hartree")), "Ha")
        if rec.get("duration_s") is not None:
            add("耗时", f"{float(rec.get('duration_s')):.2f}", "s")
        add("结果来源", "复用已有轨迹（未重跑）" if status == "cached" else "本次新算")

        notes: list[str] = []
        if rec.get("decision"):
            reason = f"（{rec.get('reason')}）" if rec.get("reason") else ""
            notes.append(f"决策：{rec.get('decision')}{reason}")
        if rec.get("active_provenance"):
            notes.append(f"活性空间来源：{rec.get('active_provenance')}")

        self.record_result_artifact(
            context,
            label=f"{formula} 计算结果",
            kind="chemflow",
            status=status,
            metrics=metrics,
            energy_hartree=vqe.get("vqe_energy"),
            run_id=run_id,
            notes=notes,
        )
        code = self._chemflow_repro_code(
            coords=coords, charge=charge, basis=basis,
            active_elec=active_elec, n_orb=n_orb, formula=formula, run_id=run_id,
        )
        self.record_code_artifact(
            context,
            code=code,
            label=f"{formula} · PySCF 复现脚本",
            language="python",
            caption="按本次 ChemFlow 输出参数（几何 / 基组 / 活性空间）生成，可直接用 PySCF 复跑 HF 与活性空间 FCI。",
            run_id=run_id,
        )

    @staticmethod
    def _chemflow_repro_code(
        *,
        coords: str,
        charge: int,
        basis: str,
        active_elec: int,
        n_orb: int,
        formula: str,
        run_id: str,
    ) -> str:
        atoms = "\n".join(
            chunk.strip()
            for chunk in str(coords or "").replace(";", "\n").splitlines()
            if chunk.strip()
        )
        return (
            f"# {formula} 复现脚本（ChemFlow 同款参数：basis={basis}, charge={charge}, "
            f"活性空间 {active_elec}e/{n_orb}o, run {run_id}）\n"
            "from pyscf import gto, scf, mcscf\n"
            "\n"
            f'mol = gto.M(atom="""\n{atoms}\n""", basis="{basis}", '
            f"charge={int(charge)}, spin=0)\n"
            "mf = scf.RHF(mol).run()\n"
            'print("HF energy (Ha):", mf.e_tot)\n'
            f"mc = mcscf.CASCI(mf, ncas={n_orb}, nelecas={active_elec}).run()\n"
            'print("Active-space FCI energy (Ha):", mc.e_tot)\n'
        )

    @staticmethod
    def _orb_note(req_orb, n_orb: int, active: dict | None = None) -> str | None:
        notes: list[str] = []
        if req_orb is not None and int(req_orb) != n_orb:
            notes.append(f"请求 n_orb={req_orb}，按可行上限调整为 {n_orb}")
        if active:
            provenance = str(active.get("provenance") or "")
            if provenance:
                notes.append(provenance)
        return "；".join(notes) if notes else None

    def _molecule_result(self, rec: dict, run_id: str, geom_source: str, *,
                         status: str, n_orb_note: str | None) -> dict:
        """把一次（新跑或缓存的）记录压成工具结果 + 「去哪看」。"""
        vqe = rec.get("vqe") or {}
        sampling = vqe.get("sampling") or {}
        scan = rec.get("scan") or {}
        series = scan.get("series") if isinstance(scan, dict) else None
        cost_curve = rec.get("cost_curve") or {}
        return {
            "status": status,
            "run_id": run_id,
            "formula": rec.get("formula"),
            "charge": rec.get("charge"),
            "basis": rec.get("basis"),
            "active": rec.get("active"),
            "n_orb_note": n_orb_note,
            "geometry_source": geom_source,
            "decision": rec.get("decision"),
            "reason": rec.get("reason"),
            "duration_s": rec.get("duration_s"),
            "created": rec.get("created"),
            "vqe": {
                "ok": vqe.get("ok"),
                "n_qubits": vqe.get("n_qubits"),
                "n_gates": vqe.get("n_gates"),
                "vqe_energy": vqe.get("vqe_energy"),
                "fci_energy": vqe.get("fci_energy"),
                "correlation_recovered": vqe.get("correlation_recovered"),
                "converged": vqe.get("converged"),
                "circuit_exported": bool(vqe.get("circuit")),
                "sampling_ok": sampling.get("ok"),
                "sampled_energy_hartree": sampling.get("measured_energy_hartree"),
            },
            "pes_points": len(series) if isinstance(series, list) else 0,
            "cost_curve_ok": bool(cost_curve.get("ok")),
            "note": (
                "该用户已有此分子/参数的轨迹，已直接复用（未重跑）；"
                "如需强制重算请传 force=true。" if status == "cached" else None
            ),
            "view": self._trajectory_view(run_id),
        }
