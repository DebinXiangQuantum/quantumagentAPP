"""ChemFlow 原生 MCP 流水线的按分子执行器。

背景（用户诉求）：把 Qchemflow 原生 ``agent run``（planner→modeling→design→
candidates→critic→report→rules 这 5 个 skill 作为**一条流水线**）按分子各跑
一次，页面只按分子展示（不再区分 skill）。

职责：
- 用 bundled chemflow CLI 生成/复用一次性签名密钥（私钥只落在 secrets 目录，
  0600，口令同样存 secrets，绝不写入代码或日志）；
- 为每个分子构造 TaskSpec，``task freeze`` 签名后 ``agent run --policy scripted``；
- 读回 summary.json / report.md / journal.jsonl，压成前端可渲染的
  「分子运行记录」，按租户落盘到 ``<output_dir>/native/<tenant>/<run_id>.json``。

失败行为：任何 CLI 失败都抛出 ValidationFailed（带尾部 stderr），绝不伪造数值。
"""

from __future__ import annotations

import asyncio
import base64
import gzip
import json
import os
import secrets
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from qap.core.config import ChemFlowConfig
from qap.core.errors import NotFoundError, ValidationFailed

from qap.agents.chemflow_runtime import ChemFlowRuntime, _resolve_command

_SIM_TEMPLATE = Path(__file__).with_name("gpu_statevector_sim.py.tmpl")
_PAULI_TEMPLATE = Path(__file__).with_name("gpu_pauli_sampling.py.tmpl")

# 在 GPU 计算节点上运行 skill_driver 的 vqe/scan：节点需预置
# ~/qap-chemflow（chemflow 源码 + chemflow_plugin/skill_driver.py）与
# scipy/pyscf。请求经 base64 传入；小结果单行 "DRIVER {json}" 回传，
# 大结果（vqe 的 Pauli 项/态矢量/线路可能数百 KB，超出 worker 单次 64KB
# stdout 上限）gzip 落盘到节点 /tmp，再由后端分块取回后解压。
_NODE_CHEMFLOW_RUNNER = r"""
import os, sys, json, time, base64, gzip, platform, traceback
base = os.path.expanduser("~/qap-chemflow")
sys.path.insert(0, base)
sys.path.insert(0, base + "/plugin")
import importlib.util
_spec = importlib.util.spec_from_file_location("skill_driver", base + "/plugin/skill_driver.py")
_sd = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_sd)
_payload = json.loads(base64.b64decode("__B64__").decode("utf-8"))
_cmd = "__CMD__"
_tok = "__TOK__"
_t0 = time.perf_counter()
try:
    _r = getattr(_sd, _cmd)(_payload)
except Exception as _exc:
    _r = {"ok": False, "error": "%s: %s" % (type(_exc).__name__, _exc),
          "trace": traceback.format_exc()[-1500:]}
if isinstance(_r, dict):
    _r.setdefault("_node", {"node": "__NODE__", "host": platform.node(),
                            "cpu_count": os.cpu_count(),
                            "duration_s": round(time.perf_counter() - _t0, 3)})
try:
    _out = json.dumps(_r, ensure_ascii=False)
except Exception as _exc:
    _out = json.dumps({"ok": False, "error": "serialize: %s" % _exc})
_raw = _out.encode("utf-8")
if len(_raw) <= 50000:
    print("DRIVER " + _out)
else:
    _gz = gzip.compress(_raw, 6)
    _p = "/tmp/qap_noderes_%s.gz" % _tok
    open(_p, "wb").write(_gz)
    print("DRIVER_FILE %s %d" % (_tok, len(_gz)))
"""


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()


def _formula(molecule: str, charge: int = 0) -> str:
    # 复用技能执行器的化学式生成（含 H 前置规则）。
    from qap.agents.chemflow_skills import molecule_formula

    return molecule_formula(molecule, charge)


#: 公网聊天可直接按名称触发的预置分子（pyscf 坐标，单位 Å；取自常用平衡结构）。
#: name -> (pyscf 坐标, 电荷, 该分子 2 电子活性空间下可用的最大 n_orb)
MOLECULE_PRESETS: dict[str, tuple[str, int, int]] = {
    "h2":   ("H 0 0 0; H 0 0 0.74", 0, 2),
    "heh":  ("He 0 0 0; H 0 0 0.774", 1, 2),
    "h3p":  ("H 0 0 0; H 0 0 0.9; H 0 0.8 -0.4", 1, 3),
    "lih":  ("Li 0 0 0; H 0 0 1.6", 0, 5),
    "lif":  ("Li 0 0 0; F 0 0 1.56", 0, 5),
    "beo":  ("Be 0 0 0; O 0 0 1.33", 0, 5),
    "beh2": ("Be 0 0 0; H 0 0 1.33; H 0 0 -1.33", 0, 5),
    "bh3":  ("B 0 0 0; H 0 1.19 0; H 1.03 -0.595 0; H -1.03 -0.595 0", 0, 5),
    "ch4":  ("C 0 0 0; H 0 0 1.09; H 1.03 0 0.36; H -0.51 0.89 0.36; H -0.51 -0.89 0.36", 0, 5),
    "nh3":  ("N 0 0 0; H 0 0.94 0.34; H 0.813 -0.47 0.34; H -0.813 -0.47 0.34", 0, 4),
    "h2o":  ("O 0 0 0; H 0 0.757 0.587; H 0 -0.757 0.587", 0, 3),
    "h2o2": ("O 0 0 0; O 0 0 1.48; H 0.5 0.5 1.9; H -0.5 -0.5 -0.42", 0, 4),
    "h2co": ("C 0 0 0; O 0 0 1.21; H 0.94 0 -0.55; H -0.94 0 -0.55", 0, 5),
    "hf":   ("H 0 0 0; F 0 0 0.917", 0, 2),
    "hcl":  ("H 0 0 0; Cl 0 0 1.275", 0, 2),
    "h2s":  ("S 0 0 0; H 0 0.97 0.63; H 0 -0.97 0.63", 0, 3),
    "ph3":  ("P 0 0 0; H 0 1.42 0.34; H 1.23 -0.71 0.34; H -1.23 -0.71 0.34", 0, 4),
    "f2":   ("F 0 0 0; F 0 0 1.412", 0, 2),
    "li2":  ("Li 0 0 0; Li 0 0 2.67", 0, 8),
    "n2":   ("N 0 0 0; N 0 0 1.098", 0, 4),
    "co":   ("C 0 0 0; O 0 0 1.128", 0, 4),
    "hcn":  ("H 0 0 0; C 0 0 1.06; N 0 0 2.22", 0, 5),
    "co2":  ("C 0 0 0; O 0 0 1.16; O 0 0 -1.16", 0, 5),
}

#: 中文/常见写法 → 规范名（公网聊天用中文说分子也能触发）。
MOLECULE_ALIASES: dict[str, str] = {
    "水": "h2o", "双氧水": "h2o2", "过氧化氢": "h2o2", "氨": "nh3", "氨气": "nh3",
    "甲烷": "ch4", "氢气": "h2", "氢分子": "h2", "氢化锂": "lih",
    "氟化氢": "hf", "氯化氢": "hcl", "硫化氢": "h2s", "磷化氢": "ph3",
    "甲醛": "h2co", "二氧化碳": "co2", "一氧化碳": "co", "氮气": "n2",
    "氮分子": "n2", "氰化氢": "hcn", "氟气": "f2", "锂二聚体": "li2",
    "硼烷": "bh3", "氧化铍": "beo", "乙硼烷": "beh2",
}


def is_coordinate_spec(spec: str) -> bool:
    """判断用户输入是 pyscf 坐标串（含分号或带元素符号的多列）而不是分子名。"""
    text = spec.strip()
    return (";" in text) or (len(text.split()) >= 4 and any(c.isalpha() for c in text))


def resolve_preset(name: str) -> tuple[str, str, int, int] | None:
    """把分子名/中文别名解析为 (canonical_name, coords, charge, max_n_orb)。"""
    key = name.strip().lower().replace("₂", "2").replace(" ", "")
    key = MOLECULE_ALIASES.get(name.strip(), key)
    if key in MOLECULE_PRESETS:
        coords, charge, max_orb = MOLECULE_PRESETS[key]
        return key, coords, charge, max_orb
    return None


def preset_names() -> list[str]:
    """预置分子名（供提示/工具描述列举）。"""
    return list(MOLECULE_PRESETS.keys())


def shot_budget(n_qubits: int, n_terms: int) -> int:
    """每「分组」的采样 shots：按组-shot 总预算反推，夹在 [8000, 400000]。

    A100(cupy) 实测：采样固定开销约 1 s，此后约 2e6 组-shot/秒。默认预算
    ``QAP_CHEMFLOW_SAMPLE_GROUP_SHOTS`` = 4e7（≈20 s 上限），把示例分子的
    有限 shots 统计误差压到 ≤1 mHa；小分子直接拿到每组 40 万 shots 的上限。
    无 GPU 时由 ``_sample_pauli`` 内的时间上限兜底，本函数只负责口径。
    """
    try:
        target = int(os.environ.get("QAP_CHEMFLOW_SAMPLE_GROUP_SHOTS", "") or 40_000_000)
    except ValueError:
        target = 40_000_000
    target = max(1_000_000, min(200_000_000, target))
    groups = max(1, int(n_terms or 1))
    shots = target // groups
    return max(8_000, min(400_000, int(shots)))


# 5 个 skill（原生流水线里的角色阶段）→ 中文友好名（时间线展示用）。
_ROLE_LABELS = {
    "planner": "chemflow-modeling（规划/建模）",
    "orchestrator": "chemflow-rules（编排/合规/预算）",
    "designer": "chemflow-design-loop（方案设计）",
    "critic": "chemflow-critic-and-report（评审）",
    "analyst": "chemflow-critic-and-report（出报告）",
}
_STATE_LABELS = {
    "INTAKE": "接单",
    "DRAFT_TASK": "起草任务",
    "AWAIT_FREEZE": "等待签名",
    "MODEL": "建模/活性空间诊断",
    "CONTROLS": "经典对照",
    "REFERENCE": "精确参考",
    "CONTROLS_RESULT": "对照结果",
    "PROPOSE": "提出候选(SQD/SCI)",
    "CHECK_REPAIR": "校验/修复",
    "COST_FILTER": "成本过滤",
    "SCREEN": "筛选运行",
    "CRITIQUE": "评审裁决",
    "REVISE": "修订",
    "REPORT": "撰写报告",
    "LEARN": "归档",
}


class ChemFlowNative:
    """按分子执行 Qchemflow 原生 agent 流水线（无跨调用可变状态）。"""

    def __init__(
        self,
        runtime: ChemFlowRuntime,
        key_dir: Path,
        output_dir: Path,
        python: Path,
        driver: Path,
        node_registry: Any | None = None,
    ) -> None:
        self._runtime = runtime
        self._key_dir = key_dir.expanduser()
        self._output_dir = output_dir.expanduser()
        self._python = python.expanduser()
        self._driver = driver.expanduser()
        self._node_registry = node_registry

    # ---------- 发现 ----------

    @classmethod
    def discover(
        cls,
        config: ChemFlowConfig,
        base_dir: Path,
        secrets_dir: Path | None,
        node_registry: Any | None = None,
    ) -> "ChemFlowNative | None":
        runtime = ChemFlowRuntime.discover(config, base_dir)
        if runtime is None:
            return None
        if secrets_dir is not None:
            key_dir = secrets_dir / "chemflow-keys"
        else:
            key_dir = base_dir / ".chemflow-keys"
        output_dir = Path(config.output_dir).expanduser()
        if not output_dir.is_absolute():
            output_dir = base_dir / output_dir
        python = runtime.command.parent / "python"
        driver = base_dir / "bundled_plugins/chemflow/chemflow_plugin/skill_driver.py"
        return cls(runtime, key_dir, output_dir, python, driver, node_registry)

    @property
    def available(self) -> bool:
        return self._runtime.command.is_file()

    @property
    def output_dir(self) -> Path:
        """轨迹与产物根目录（``<output_dir>/native/<tenant>/<run_id>.json``）。"""
        return self._output_dir

    # ---------- 子进程 ----------

    async def _invoke(self, args: list[str], *, extra_env: dict[str, str] | None = None):
        env = dict(os.environ)
        env.setdefault("OMP_NUM_THREADS", "1")
        env.setdefault("PYTHONUNBUFFERED", "1")
        if extra_env:
            env.update(extra_env)
        try:
            process = await asyncio.create_subprocess_exec(
                str(self._runtime.command), *args, env=env,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            )
        except OSError as exc:
            raise ValidationFailed(f"cannot start chemflow: {exc}") from exc
        try:
            stdout, stderr = await asyncio.wait_for(
                process.communicate(), timeout=self._runtime.timeout_seconds
            )
        except asyncio.TimeoutError as exc:
            process.kill()
            await process.communicate()
            raise ValidationFailed("chemflow command timed out") from exc
        return (
            process.returncode,
            stdout.decode("utf-8", errors="replace"),
            stderr.decode("utf-8", errors="replace"),
        )

    def _passphrase(self) -> bytes:
        """读取/创建签名口令（存 secrets，0600），不打印、不入库。"""
        self._key_dir.mkdir(parents=True, exist_ok=True)
        path = self._key_dir / "passphrase"
        if path.is_file():
            return path.read_text(encoding="utf-8").strip().encode()
        value = secrets.token_urlsafe(32)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            stream.write(value)
        return value.encode()

    async def _ensure_keys(self) -> Path:
        public = self._key_dir / "public.pem"
        private = self._key_dir / "private.pem"
        if not (public.is_file() and private.is_file()):
            passphrase = self._passphrase().decode()
            code, out, err = await self._invoke(
                ["keys", "init", "--dir", str(self._key_dir)],
                extra_env={"CHEMFLOW_KEY_PASSPHRASE": passphrase},
            )
            if code != 0 or not public.is_file():
                raise ValidationFailed(f"chemflow keys init failed: {(err or out).strip()[-400:]}")
        return public

    async def _freeze(self, spec: dict, approver: str, out_path: Path) -> Path:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        spec_path = out_path.with_suffix(".spec.json")
        spec_path.write_text(json.dumps(spec, ensure_ascii=False, indent=2), encoding="utf-8")
        passphrase = self._passphrase().decode()
        code, out, err = await self._invoke(
            ["--key-dir", str(self._key_dir), "task", "freeze",
             "--from", str(spec_path), "--approver", approver, "--out", str(out_path)],
            extra_env={"CHEMFLOW_KEY_PASSPHRASE": passphrase},
        )
        if code != 0 or not out_path.is_file():
            raise ValidationFailed(f"chemflow task freeze failed: {(err or out).strip()[-400:]}")
        return out_path

    async def _driver_call(self, command: str, payload: dict, *, timeout: float = 600) -> dict:
        """用 bundled venv 调 skill_driver <command>（JSON stdin），返回结果字典。"""
        env = dict(os.environ)
        env.setdefault("OMP_NUM_THREADS", "1")
        env.setdefault("PYTHONUNBUFFERED", "1")
        try:
            process = await asyncio.create_subprocess_exec(
                str(self._python), str(self._driver), command,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, env=env,
            )
        except OSError as exc:
            return {"ok": False, "error": f"cannot start driver {command}: {exc}"}
        try:
            stdout, stderr = await asyncio.wait_for(
                process.communicate(json.dumps(payload).encode()), timeout=timeout
            )
        except asyncio.TimeoutError:
            process.kill()
            await process.communicate()
            return {"ok": False, "error": f"{command} timed out"}
        text = stdout.decode("utf-8", errors="replace")
        parsed = None
        for line in text.splitlines():
            if line.strip().startswith("{"):
                try:
                    parsed = json.loads(line)
                except json.JSONDecodeError:
                    parsed = None
        if parsed is None:
            return {"ok": False, "error": (stderr.decode("utf-8", "replace") or text)[-400:]}
        return parsed

    async def _node_driver_call(self, command: str, payload: dict, *, timeout: float = 900) -> dict | None:
        """把 skill_driver 的 vqe/scan/cost_scan 下放到在线 GPU 计算节点执行。

        节点用其多核 CPU 跑 PySCF/scipy；结果若较大（vqe 的 Pauli 项/态矢量/
        线路常达数百 KB），gzip 落盘节点 /tmp 后由后端分块取回解压，规避 worker
        单次 64KB stdout 上限。节点不可达/失败/无回传则返回 None，调用方回落本机。
        """
        target = self._gpu_target()
        if target is None:
            return None
        node_id, url = target
        try:
            b64 = base64.b64encode(json.dumps(payload).encode("utf-8")).decode("ascii")
        except Exception:
            return None
        tok = secrets.token_hex(8)
        code = (_NODE_CHEMFLOW_RUNNER.replace("__B64__", b64)
                .replace("__CMD__", command).replace("__NODE__", node_id)
                .replace("__TOK__", tok))
        from qap.compute.worker_client import NodeWorkerClient

        client = NodeWorkerClient(url)
        try:
            result = await client.execute(code, timeout_s=min(self._runtime.timeout_seconds, timeout), packages=[])
            stdout = str(result.get("stdout") or "")
            for line in stdout.splitlines():
                if line.startswith("DRIVER_FILE "):
                    parts = line[len("DRIVER_FILE "):].split()
                    if len(parts) >= 2 and parts[0] == tok:
                        try:
                            size = int(parts[1])
                        except ValueError:
                            return None
                        raw = await self._fetch_node_file(client, tok, size)
                        if raw is None:
                            return None
                        try:
                            return json.loads(gzip.decompress(raw).decode("utf-8"))
                        except Exception:
                            return None
            for line in stdout.splitlines():
                if line.startswith("DRIVER "):
                    try:
                        return json.loads(line[len("DRIVER "):])
                    except json.JSONDecodeError:
                        return None
            return None
        except Exception:
            return None
        finally:
            close = getattr(client, "aclose", None)
            if close is not None:
                try:
                    await close()
                except Exception:
                    pass

    async def _fetch_node_file(self, client, tok: str, size: int) -> bytes | None:
        """从节点 /tmp 分块（每块 <64KB 上限）取回 gzip 结果文件并拼接。"""
        step = 45000
        out = bytearray()
        off = 0
        path = "/tmp/qap_noderes_%s.gz" % tok
        while off < size:
            n = min(step, size - off)
            fetch = (
                "import base64, sys\n"
                "d = open(%r, 'rb').read()[%d:%d]\n" % (path, off, off + n)
                + "sys.stdout.write('CHUNK ' + base64.b64encode(d).decode())\n"
            )
            try:
                res = await client.execute(fetch, timeout_s=120, packages=[])
            except Exception:
                return None
            got = None
            for line in str(res.get("stdout") or "").splitlines():
                if line.startswith("CHUNK "):
                    got = line[len("CHUNK "):]
                    break
            if got is None:
                return None
            try:
                out.extend(base64.b64decode(got))
            except Exception:
                return None
            off += n
        try:
            await client.execute(
                "import os\n"
                "try:\n    os.remove(%r)\nexcept Exception:\n    pass\n" % path,
                timeout_s=60, packages=[])
        except Exception:
            pass
        return bytes(out)

    async def _vqe(
        self, molecule: str, *, charge: int, basis: str, active_elec: int, active_orb: int
    ) -> dict:
        """调 skill_driver vqe（UCCSD 变分优化 + 导出门电路）。

        优先下放到在线 GPU 计算节点（用其多核 CPU 跑 PySCF/scipy）；节点不可达
        或失败则回落本机 CPU。两条路径执行的是同一份 skill_driver 代码，结果一致。
        """
        payload = {
            "molecule": molecule, "basis": basis, "charge": charge, "spin": 0,
            "active_n_orb": active_orb, "active_n_elec": active_elec,
        }
        node = await self._node_driver_call("vqe", payload, timeout=260)
        if isinstance(node, dict) and node.get("ok"):
            return node
        local = await self._driver_call("vqe", payload, timeout=260)
        if isinstance(local, dict):
            local.setdefault("_node", {"node": "cpu-local", "cpu_count": None, "fallback": True})
        return local

    async def _cost_scan(
        self, molecule: str, *, charge: int, basis: str, active_elec: int,
        sizes: tuple[int, ...] = (2, 3, 4), max_sizes: int = 6,
    ) -> dict:
        """调 skill_driver cost_scan：≥3 个活性空间尺寸实测成本并拟合规模–成本幂律。

        优先下放到在线 GPU 计算节点（多核 CPU 实测墙钟），失败回落本机 CPU。
        """
        payload = {
            "molecule": molecule, "basis": basis, "charge": charge, "spin": 0,
            "active_n_elec": active_elec, "sizes": list(sizes),
            "max_sizes": int(max_sizes),
        }
        node = await self._node_driver_call("cost_scan", payload, timeout=260)
        if isinstance(node, dict) and node.get("ok"):
            return node
        local = await self._driver_call("cost_scan", payload, timeout=260)
        if isinstance(local, dict):
            local.setdefault("_node", {"node": "cpu-local", "cpu_count": None, "fallback": True})
        return local

    async def _scan(
        self, molecule: str, *, charge: int, basis: str, active_elec: int,
        active_orb: int, points: int = 7, compute_fci: bool = True,
    ) -> dict:
        """调 skill_driver scan：沿锚点-移动原子键做一维扫描（HF/CCSD(T)/FCI 势能面曲线）。

        优先下放到在线 GPU 计算节点（多核 CPU + PySCF），失败回落本机 CPU。
        """
        payload = {
            "molecule": molecule, "basis": basis, "charge": charge, "spin": 0,
            "active_n_orb": active_orb, "active_n_elec": active_elec,
            "points": int(points), "compute_fci": bool(compute_fci),
        }
        node = await self._node_driver_call("scan", payload, timeout=260)
        if isinstance(node, dict) and node.get("ok"):
            return node
        local = await self._driver_call("scan", payload, timeout=260)
        if isinstance(local, dict):
            local.setdefault("_node", {"node": "cpu-local", "cpu_count": None, "fallback": True})
        return local

    # ---------- GPU 采样（导出线路 → A100 有限 shots） ----------

    def _gpu_target(self) -> tuple[str, str] | None:
        registry = self._node_registry
        if registry is None:
            return None
        candidates = []
        try:
            ids = registry.code_capable_ids()
        except Exception:
            return None
        for node_id in ids:
            try:
                node = registry.find(node_id)
            except Exception:
                node = None
            if node is not None and getattr(node, "kind", None) == "gpu":
                candidates.append(node_id)
        if not candidates:
            return None
        candidates.sort(key=lambda item: 0 if "a100" in item.lower() else 1)
        target = candidates[0]
        try:
            url = registry.exec_endpoint(target)
        except Exception:
            return None
        return (target, url) if url else None

    async def _sample_pauli(self, circuit: dict, pauli_terms: list, shots: int,
                            seed: int = 0, state_vector: list | None = None) -> dict:
        """对 UCCSD 优化态做**含非对角项**的全能量有限 shots 采样。

        优先用导出的门电路；若线路因态制备合成精度不足而未导出（state_vector
        非空）则直接用**真实归一化优化态矢量**演化并采样。两者都是真实态矢量
        + 真实有限次采样，绝不伪造。优先分发到在线 GPU 节点；无 GPU 时回落本机 CPU。
        """
        template = _PAULI_TEMPLATE.read_text(encoding="utf-8")
        code = (
            template.replace("__CIRCUIT_JSON__", json.dumps(circuit))
            .replace("__PAULI_TERMS__", json.dumps(pauli_terms))
            .replace("__STATE_VECTOR__", json.dumps(state_vector))
            .replace("__SHOTS__", str(int(shots)))
            .replace("__SEED__", str(int(seed)))
        )
        target = self._gpu_target()
        if target is not None:
            node_id, url = target
            from qap.compute.worker_client import NodeWorkerClient

            client = NodeWorkerClient(url)
            try:
                result = await client.execute(
                    code, timeout_s=min(self._runtime.timeout_seconds, 900.0), packages=[])
            except Exception as exc:
                raise ValidationFailed(f"GPU node {node_id} dispatch failed: {exc}") from exc
            finally:
                close = getattr(client, "aclose", None)
                if close is not None:
                    try:
                        await close()
                    except Exception:
                        pass
            stdout = str(result.get("stdout") or "")
            stderr = str(result.get("stderr") or "")
            exit_code = result.get("exit_code")
            duration_ms = result.get("duration_ms")
        else:
            # 本地 CPU 回落：强制 numpy（即便环境里装了 cupy 但无 GPU 也能跑）。
            node_id = "cpu-local"
            guarded = "import sys\nsys.modules.setdefault('cupy', None)\n" + code
            stdout, stderr, exit_code, duration_ms = await self._run_local_python(
                guarded, timeout=min(self._runtime.timeout_seconds, 900.0))
        payload = None
        for line in stdout.splitlines():
            if line.startswith("RESULT "):
                try:
                    payload = json.loads(line[len("RESULT "):])
                except json.JSONDecodeError:
                    payload = None
        if exit_code != 0 or not payload or not payload.get("ok"):
            detail = payload.get("error") if payload else stderr[:300]
            raise ValidationFailed(f"{node_id} sampling failed: {detail}")
        return {
            "counts": {str(k): int(v) for k, v in payload["counts"].items()},
            "node_id": node_id,
            "device": payload.get("device"),
            "backend": payload.get("backend"),
            "shots": int(shots),
            "shots_total": payload.get("shots_total"),
            "n_terms": payload.get("n_terms"),
            "n_groups": payload.get("n_groups"),
            "energy": payload.get("energy"),
            "energy_stderr": payload.get("energy_stderr"),
            "duration_ms": duration_ms,
        }

    async def _sample_row(self, *, circuit: dict, pauli_terms: list, prepared: dict,
                          vqe: dict, shots: int, state_vector: list | None,
                          with_counts: bool = False) -> dict:
        """对**一条具体线路**做有限 shots 全能量采样，返回精简结果行。

        ``state_vector`` 非空时直接以其为基态（ansatz 的精确优化态，最快且无线路噪声）；
        为空时按 ``circuit`` 真实演化——min/lean 等编译线路制备的态与收敛态略有差异，
        必须真实跑它们的线路才能得到「各自」的实测能量。
        """
        shot_result = await self._sample_pauli(
            circuit, pauli_terms, shots=shots, state_vector=state_vector)
        # 计算基 counts → top 行列式 / HF 态占比（对角诊断，非最终能量）
        analysis = await self._driver_call(
            "analyze", {"prepared": prepared, "counts": shot_result["counts"]},
            timeout=300,
        )
        e_sample = shot_result.get("energy")
        hf = vqe.get("hf_energy")
        fci = vqe.get("fci_energy")
        corr_total = None if hf is None or fci is None else hf - fci
        corr_sample = None if hf is None or e_sample is None else hf - e_sample
        row = {
            "ok": True,
            "estimator": "full-hamiltonian (off-diagonal included)",
            "device": shot_result.get("device"),
            "backend": shot_result.get("backend"),
            "node_id": shot_result.get("node_id"),
            "shots": shot_result.get("shots"),
            "shots_total": shot_result.get("shots_total"),
            "n_terms": shot_result.get("n_terms"),
            "n_groups": shot_result.get("n_groups"),
            "duration_ms": shot_result.get("duration_ms"),
            "measured_energy_hartree": e_sample,
            "energy_stderr_hartree": shot_result.get("energy_stderr"),
            "hf_state_probability": analysis.get("hf_state_probability"),
            "counts_keys": len(shot_result["counts"]),
            "gate_count": len((circuit or {}).get("operations") or []),
            "correlation_energy_hartree": corr_total,
            "sampled_correlation_energy_hartree": corr_sample,
            "sampled_correlation_recovered": (
                None if corr_sample is None or not corr_total or abs(corr_total) < 1e-12
                else corr_sample / corr_total
            ),
            "delta_vs_vqe": (
                None if e_sample is None or vqe.get("vqe_energy") is None
                else e_sample - vqe["vqe_energy"]
            ),
        }
        if with_counts:
            row["top_determinants"] = (analysis.get("top_determinants") or [])[:8]
        return row

    async def _sample_all_variants(self, vqe: dict, pauli_terms: list, *,
                                   shots: int, state_vector: list | None,
                                   ansatz_sampling: dict) -> dict:
        """对 ansatz / min / lean 三条线路**各自**采样；指纹相同的线路复用结果。

        返回 ``{"ansatz": row, "min": row?, "lean": row?}``，每行含该线路自己的实测
        能量、标准误、HF 占比、门数与相对 VQE 能量偏差——电路不同则结果不同。
        """
        import hashlib

        def _fp(circ: dict | None) -> str | None:
            ops = (circ or {}).get("operations") or []
            if not ops:
                return None
            return hashlib.sha256(
                json.dumps(ops, sort_keys=True, ensure_ascii=False).encode("utf-8")
            ).hexdigest()

        def _row(key: str, circ: dict, samp: dict, reused_from: str | None = None) -> dict:
            out = {
                "variant": key,
                "ok": bool(samp.get("ok")),
                "gate_count": len((circ or {}).get("operations") or []),
                "node_id": samp.get("node_id"),
                "device": samp.get("device"),
                "shots": samp.get("shots"),
                "measured_energy_hartree": samp.get("measured_energy_hartree"),
                "energy_stderr_hartree": samp.get("energy_stderr_hartree"),
                "hf_state_probability": samp.get("hf_state_probability"),
                "delta_vs_vqe": samp.get("delta_vs_vqe"),
            }
            if reused_from:
                out["reused_from"] = reused_from
            if not samp.get("ok") and samp.get("error"):
                out["error"] = samp.get("error")
            return out

        out: dict[str, dict] = {}
        ansatz_circ = vqe.get("circuit") or {}
        out["ansatz"] = _row("ansatz", ansatz_circ, ansatz_sampling)
        seen: dict[str, str] = {}
        f_ans = _fp(ansatz_circ)
        if f_ans:
            seen[f_ans] = "ansatz"
        for key, field in (("min", "circuit_min"), ("lean", "circuit_lean")):
            circ = vqe.get(field) or {}
            if not (circ.get("operations") or []):
                continue
            fp = _fp(circ)
            if fp and fp in seen:  # 与已有线路逐门相同：直接复用，省一次采样
                src = seen[fp]
                out[key] = _row(key, circ, out.get(src) or {}, reused_from=src)
                continue
            # 优先用该线路**自身**制备的态矢量（driver 由 qiskit 仿真给出，已与
            # psi_full 对齐）；无则回退按电路真实演化。两者都得到这条线路自己的结果。
            variant_sv = vqe.get(f"circuit_{key}_state_vector")
            try:
                samp = await self._sample_row(
                    circuit=circ, pauli_terms=pauli_terms, prepared=vqe["prepared"],
                    vqe=vqe, shots=shots, state_vector=variant_sv,
                )
            except ValidationFailed as exc:
                samp = {"ok": False, "error": str(exc)}
            out[key] = _row(key, circ, samp)
            if fp:
                seen[fp] = key
        return out

    async def _run_local_python(self, code: str, *, timeout: float = 300.0):
        """用 bundled runtime python 在本机执行一段脚本，返回 (stdout, stderr, code, ms)。"""
        import tempfile

        env = dict(os.environ)
        env.setdefault("PYTHONUNBUFFERED", "1")
        env.setdefault("OMP_NUM_THREADS", "1")
        begun = time.perf_counter()
        with tempfile.TemporaryDirectory() as td:
            script = Path(td) / "local_sampling.py"
            script.write_text(code, encoding="utf-8")
            process = await asyncio.create_subprocess_exec(
                str(self._python), str(script),
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, env=env,
            )
            try:
                stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=timeout)
            except asyncio.TimeoutError as exc:
                process.kill()
                await process.communicate()
                raise ValidationFailed("local sampling timed out") from exc
        ms = int((time.perf_counter() - begun) * 1000)
        return (stdout.decode("utf-8", errors="replace"),
                stderr.decode("utf-8", errors="replace"),
                process.returncode, ms)

    # ---------- 运行 ----------

    @staticmethod
    def build_spec(
        molecule: str,
        *,
        charge: int = 0,
        basis: str = "sto-3g",
        active_elec: int = 2,
        active_orb: int = 2,
    ) -> dict:
        n_alpha = active_elec // 2
        n_beta = active_elec - n_alpha
        return {
            "question": f"{_formula(molecule, charge)} ground energy",
            "target": {
                "molecule": {"atoms": molecule, "charge": charge, "spin": 0},
                "electronic_model": {"basis": basis},
                "active": {"n_elec": active_elec, "n_orb": active_orb},
                "sector": {"n_alpha": n_alpha, "n_beta": n_beta, "n_orb": active_orb},
            },
            # 真实验收门：与精确解（FCI）的绝对误差 <= 化学精度 1.6 mHa。
            # 有了门，classical 控制项/参考项才能被判 PASS，critic 才能给出
            # "stop/use classical" 这类有依据的结论，而不是永远 revise。
            "gates": [{"kind": "abs_error_vs_exact", "threshold": 1.6e-3, "unit": "hartree"}],
            "allowed_effects": ["pure", "random"],
            "budget": {"wall_s": 300, "cpu_core_s": 600, "sim_shots": 500000},
            "decision": f"screening {_formula(molecule, charge)} candidates",
        }

    async def run_molecule(
        self,
        *,
        tenant_id: str,
        run_id: str,
        molecule: str,
        charge: int = 0,
        basis: str = "sto-3g",
        active_elec: int = 2,
        active_orb: int = 2,
        active_provenance: str = "",
        cost_basis: str = "6-31g",
        scan_points: int = 7,
        run_scan: bool = True,
        run_cost_scan: bool = True,
        scan_compute_fci: bool = True,
    ) -> dict:
        await self._ensure_keys()
        public = self._key_dir / "public.pem"
        spec = self.build_spec(
            molecule, charge=charge, basis=basis,
            active_elec=active_elec, active_orb=active_orb,
        )
        # 命名空间按租户隔离：不同用户同一 run_id 不共享任务/工作目录。
        tasks_dir = self._output_dir / "native" / "_tasks" / tenant_id
        task_path = await self._freeze(spec, tenant_id, tasks_dir / f"{run_id}.json")

        run_dir = self._output_dir / "native" / "runs" / tenant_id / run_id
        if run_dir.exists():
            import shutil

            shutil.rmtree(run_dir)
        run_dir.mkdir(parents=True, exist_ok=True)
        started = time.perf_counter()
        code, stdout, stderr = await self._invoke(
            ["agent", "run", "--task", str(task_path),
             "--public-key", str(public), "--out", str(run_dir), "--policy", "scripted"]
        )
        summary = self._read_json(run_dir / "summary.json")
        report = self._read_text(run_dir / "report.md")
        roles = self._parse_journal(run_dir / "journal.jsonl")
        if code != 0 and summary is None:
            raise ValidationFailed(
                f"chemflow agent run failed (exit={code}): {(stderr or stdout).strip()[-400:]}"
            )
        summary = summary or {}
        results = []
        for item in summary.get("results", []) or []:
            cost = item.get("cost") or {}
            results.append({
                "node": item.get("node"),
                "value_hartree": self._num_hartree(item.get("value")),
                "relation": item.get("relation"),
                "evidence": item.get("evidence"),
                "gate_verdict": item.get("gate_verdict"),
                "backend_kind": item.get("backend_kind"),
                "sim_shots": cost.get("sim_shots"),
                "wall_s": cost.get("wall_s"),
            })
        record = {
            "run_id": run_id,
            "tenant_id": tenant_id,
            "molecule": molecule,
            "formula": _formula(molecule, charge),
            "charge": charge,
            "basis": basis,
            "active": {"n_elec": active_elec, "n_orb": active_orb},
            "active_provenance": (active_provenance or
                                  f"{active_elec}e/{active_orb}o（调用方未提供来源说明）"),
            "decision": summary.get("decision"),
            "reason": summary.get("reason"),
            "candidate": summary.get("candidate"),
            "spent": summary.get("spent"),
            "limits": summary.get("limits"),
            "results": results,
            "roles": roles,
            "report": report,
            "exit_code": code,
            "duration_s": round(time.perf_counter() - started, 6),
            "created": _now_iso(),
        }
        # 真·量子线路：对同一活性空间跑 UCCSD-VQE（含纠缠 + 参数优化）。
        vqe = await self._vqe(
            molecule, charge=charge, basis=basis,
            active_elec=active_elec, active_orb=active_orb,
        )
        record["vqe"] = self._compact_vqe(vqe)
        # 把优化后的线路/态矢量 → 有限 shots **全能量**采样（含非对角项）。
        _prep = vqe.get("prepared") or {}
        _state_vector = _prep.get("state_vector")
        if vqe.get("ok") and _prep and (vqe.get("circuit") or _state_vector):
            try:
                pauli_terms = _prep.get("pauli_terms") or []
                _nq = int(vqe.get("n_qubits") or 0)
                # shots 按「分组 × shots」总预算反推（大线路不再被砍到 4000）
                _shots = shot_budget(_nq, len(pauli_terms))
                _circuit_arg = vqe.get("circuit") or {"qubits": _nq, "operations": []}
                sampling = await self._sample_row(
                    circuit=_circuit_arg, pauli_terms=pauli_terms,
                    prepared=vqe["prepared"], vqe=vqe, shots=_shots,
                    state_vector=_state_vector, with_counts=True,
                )
                record["vqe"]["sampling"] = sampling
                # 三种电路（ansatz/min/lean）线路不同 → 制备态不同 → 实测能量/分布不同，
                # 必须**各自独立采样**（各自真实演化自己的线路），绝不共用一条结果。
                record["vqe"]["sampling_variants"] = await self._sample_all_variants(
                    vqe, pauli_terms, shots=_shots, state_vector=_state_vector,
                    ansatz_sampling=sampling,
                )
            except ValidationFailed as exc:
                record["vqe"]["sampling"] = {"ok": False, "error": str(exc)}
        record["vqe"]["circuit_note"] = vqe.get("circuit_note")

        # 势能面能量曲线（沿键扫描 HF/CCSD(T)/FCI），供前端 EnergyCurveChart 展示。
        # 体系越大扫描越慢（每个点都要做全分子 SCF/CCSD(T)），按规模可精简或跳过，
        # 并在记录里如实标注 scope，绝不伪造曲线。
        if run_scan and scan_points >= 2:
            try:
                scan_result = await self._scan(
                    molecule, charge=charge, basis=basis,
                    active_elec=active_elec, active_orb=active_orb,
                    points=scan_points, compute_fci=scan_compute_fci,
                )
                if scan_result.get("ok") and isinstance(scan_result.get("scan"), dict):
                    record["scan"] = scan_result["scan"]
                    record["scan"]["compute"] = scan_result.get("_node")
            except ValidationFailed as exc:
                record["scan_error"] = str(exc)
        else:
            record["scan_note"] = "体系较大，已跳过 PES 扫描（避免长时间全分子 SCF）；VQE/采样/决策仍有效。"

        # ≥3 个活性空间尺寸的成本曲线（实测墙钟/CPU 时间 + log–log 标度指数）。
        if run_cost_scan:
            try:
                cost_curve = await self._cost_scan(
                    molecule, charge=charge, basis=cost_basis, active_elec=active_elec,
                )
                if cost_curve.get("ok"):
                    record["cost_curve"] = cost_curve
                    record["cost_curve"]["compute"] = cost_curve.get("_node")
            except ValidationFailed as exc:
                record["cost_curve"] = {"ok": False, "error": str(exc)}
        else:
            record["cost_curve"] = {"ok": False, "error": "体系较大，成本标度扫描已跳过"}

        out_dir = self._output_dir / "native" / tenant_id
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / f"{run_id}.json").write_text(
            json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        return record

    def _compact_vqe(self, vqe: dict) -> dict:
        """裁剪 VQE 结果：保留可展示信息 + 生成的 UCCSD 门电路（供前端渲染）。

        丢弃 prepared/params/generators 等大字段；保留 circuit(qubits+operations)
        以便分子详情页展示"由五个 skill 流水线 + UCCSD-VQE 真实生成的量子线路"。
        """
        if not vqe.get("ok"):
            return {"ok": False, "error": vqe.get("error", "vqe failed")}
        circuit = vqe.get("circuit") or {}
        operations = circuit.get("operations") or []
        _MAX_OPS = 20000
        _note = vqe.get("circuit_note")
        if len(operations) > _MAX_OPS:
            # 极端情况下状态制备合成会退化成稠密酉门的百万级门——不落盘、不渲染。
            _note = (f"线路门数 {len(operations)} 超过渲染上限 {_MAX_OPS}，"
                     "前端仅显示门数；VQE 能量/收敛曲线与 PES 曲线仍有效。")
            _circuit_dump = None
        elif operations:
            _circuit_dump = {"qubits": circuit.get("qubits"), "operations": operations}
        else:
            _circuit_dump = None
            if not _note:
                _note = ("该活性空间下未导出门电路（状态制备合成保真度不足）；"
                         "VQE 能量、收敛曲线与 PES 曲线均有效，有限 shots 采样由真实优化态矢量完成。")
        return {
            "ok": True,
            "ansatz": vqe.get("ansatz"),
            "n_qubits": vqe.get("n_qubits"),
            "n_determinants": vqe.get("n_determinants"),
            "n_params": vqe.get("n_params"),
            "hf_energy": vqe.get("hf_energy"),
            "vqe_energy": vqe.get("vqe_energy"),
            "fci_energy": vqe.get("fci_energy"),
            "correlation_recovered": vqe.get("correlation_recovered"),
            "iterations": vqe.get("iterations"),
            "converged": vqe.get("converged"),
            "energy_history": vqe.get("energy_history"),
            "method_note": vqe.get("method_note"),
            "n_gates": len(operations),
            "circuit": _circuit_dump,
            "circuit_kind": vqe.get("circuit_kind"),
            "circuit_note": _note,
            # 抗噪最小等价线路（保真度 ≥ 0.99，两比特门最少）：真机提交优先用它
            "circuit_min": self._compact_circuit(vqe.get("circuit_min")),
            "circuit_min_note": vqe.get("circuit_min_note"),
            "circuit_min_gates": vqe.get("circuit_min_gates"),
            # 高压缩抗噪线路（保真度 ≥0.99 且能量偏差 ≤1 mHa）
            "circuit_lean": self._compact_circuit(vqe.get("circuit_lean")),
            "circuit_lean_note": vqe.get("circuit_lean_note"),
            "circuit_lean_gates": vqe.get("circuit_lean_gates"),
            "circuit_metrics": (vqe.get("circuit_metrics") or [])[:8],
            "ansatz_parameters": (vqe.get("ansatz_parameters") or [])[:400],
            "compute": vqe.get("_node") or vqe.get("compute"),
        }

    @staticmethod
    def _compact_circuit(circuit: dict | None, max_ops: int = 20000) -> dict | None:
        """裁剪一条门电路（超过渲染上限则不落盘/不渲染，只保留门数）。"""
        if not isinstance(circuit, dict):
            return None
        ops = circuit.get("operations") or []
        if not ops or len(ops) > max_ops:
            return None
        return {"qubits": circuit.get("qubits"), "operations": ops}

    # ---------- 工具 ----------

    @staticmethod
    def _num_hartree(value: Any) -> float | None:
        if not isinstance(value, str):
            return None
        parts = value.split()
        try:
            return float(parts[0])
        except (ValueError, IndexError):
            return None

    @staticmethod
    def _read_json(path: Path) -> dict | None:
        if not path.is_file():
            return None
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None

    @staticmethod
    def _read_text(path: Path) -> str:
        if not path.is_file():
            return ""
        try:
            return path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return ""

    @staticmethod
    def _parse_journal(path: Path) -> list[dict]:
        if not path.is_file():
            return []
        roles: list[dict] = []
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return []
        for line in text.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                data = json.loads(line)
            except json.JSONDecodeError:
                continue
            role = str(data.get("role") or "")
            state = str(data.get("state") or "")
            decision = data.get("decision") or {}
            roles.append({
                "role": role,
                "role_label": _ROLE_LABELS.get(role, role),
                "state": state,
                "state_label": _STATE_LABELS.get(state, state),
                "decision_keys": sorted(decision.keys()) if isinstance(decision, dict) else [],
                "tool_calls": len(data.get("tool_calls") or []),
            })
        return roles

    async def geometry(self, *, name: str | None = None, smiles: str | None = None,
                       atoms: str | None = None, charge: int = 0) -> dict:
        """name/中文别名/SMILES/坐标 → pyscf 几何（在 bundled venv 内用 RDKit 生成）。

        返回 ``{"ok", "atoms", "name", "formula", "charge", "n_atoms", "source"}``；
        无法解析时 ``ok=False`` 并带可读原因（绝不编造结构）。
        """
        payload: dict = {"charge": int(charge)}
        if name:
            payload["name"] = name
        if smiles:
            payload["smiles"] = smiles
        if atoms:
            payload["atoms"] = atoms
        return await self._driver_call("geometry", payload, timeout=120)

    #: 种子数据集目录名（``<output_dir>/native/<SEED_TENANT>/``，即页面示例的 6 个分子）。
    SEED_TENANT = "demo"

    def _ensure_seed(self, tenant_id: str) -> int:
        """首次访问时把示例分子记录复制到该租户，返回复制条数。

        为什么需要：每个账户的轨迹是**租户隔离**的（不同用户不混），新注册账户
        没有历史记录，页面会空白；而示例分子（H₂/H₂O/N₂/CO₂/C₆H₆/乙醇）是
        共享的演示数据。这里把它们各复制一份到该账户目录（改写 ``tenant_id``），
        使任意账户一进「分子轨迹」页就有内容，且删除/新增只影响自己的副本。

        幂等性：租户目录写 ``.seeded`` 标记后不再注入（用户「清空旧记录」也会
        写该标记，避免删完又被塞回来）。种子缺失（未跑过示例）时静默跳过。
        """
        if not tenant_id or tenant_id == self.SEED_TENANT:
            return 0
        target = self._output_dir / "native" / tenant_id
        marker = target / ".seeded"
        if marker.is_file():
            return 0
        seed_dir = self._output_dir / "native" / self.SEED_TENANT
        if not seed_dir.is_dir():
            # 种子还没生成（示例分子没跑过）：不写标记，等种子出现后再注入。
            return 0
        target.mkdir(parents=True, exist_ok=True)
        copied = 0
        if True:
            for path in sorted(seed_dir.glob("*.json")):
                data = self._read_json(path)
                if not data:
                    continue
                data["tenant_id"] = tenant_id
                data["seeded_from"] = self.SEED_TENANT
                (target / path.name).write_text(
                    json.dumps(data, ensure_ascii=False), encoding="utf-8")
                copied += 1
        marker.write_text("seeded\n", encoding="utf-8")
        return copied

    def find_run(self, tenant_id: str, run_id: str) -> dict | None:
        """按租户取已有轨迹记录（不存在返回 None）。用于「已有就不重跑」。"""
        self._ensure_seed(tenant_id)
        path = self._output_dir / "native" / tenant_id / f"{run_id}.json"
        data = self._read_json(path)
        if data and data.get("tenant_id") == tenant_id:
            return data
        return None

    # ---------- 查询（按租户隔离） ----------

    def list_runs(self, tenant_id: str) -> list[dict]:
        # 首次访问的账户先落地一份「示例分子」种子（每个账户各一份副本），
        # 之后都只读写自己的目录 —— 既保证新账户一进页面就能看到 6 个分子，
        # 又不把不同用户的数据混在一起；用户清空记录后写 .seeded 标记，不再注入。
        self._ensure_seed(tenant_id)
        directory = self._output_dir / "native" / tenant_id
        if not directory.is_dir():
            return []
        records = []
        for path in sorted(directory.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
            data = self._read_json(path)
            if data and data.get("tenant_id") == tenant_id:
                # 列表不含大字段 report/roles/vqe.circuit，减小响应
                item = {k: v for k, v in data.items() if k not in ("report", "roles")}
                if isinstance(item.get("vqe"), dict):
                    item["vqe"] = {k: v for k, v in item["vqe"].items() if k != "circuit"}
                records.append(item)
        return records

    def delete_run(self, tenant_id: str, run_id: str) -> None:
        """删除单个分子运行记录（含其产物目录），租户不匹配按不存在处理。

        失败行为：文件不存在或属于其他租户 → :class:`NotFoundError`（跨租户
        探测不泄漏存在性）。产物目录清理失败不阻断记录删除——记录已不可见，
        残留目录只会浪费磁盘，不影响正确性。
        """
        path = self._output_dir / "native" / tenant_id / f"{run_id}.json"
        data = self._read_json(path)
        if not data or data.get("tenant_id") != tenant_id:
            raise NotFoundError("chemflow molecule run", run_id)
        path.unlink()
        self._purge_artifacts(run_id)

    def clear_runs(self, tenant_id: str) -> int:
        """清空该租户的全部分子运行记录，返回删除条数（其他租户不受影响）。"""
        directory = self._output_dir / "native" / tenant_id
        if not directory.is_dir():
            return 0
        # 先落标记：清空后不再自动注入示例分子（否则删完又回来）。
        try:
            (directory / ".seeded").write_text("cleared\n", encoding="utf-8")
        except OSError:
            pass
        removed = 0
        for path in directory.glob("*.json"):
            data = self._read_json(path)
            if not data or data.get("tenant_id") != tenant_id:
                continue
            try:
                path.unlink()
            except OSError:
                continue
            removed += 1
            self._purge_artifacts(path.stem)
        return removed

    def _purge_artifacts(self, run_id: str) -> None:
        """删除该运行在 ``<output_dir>/runs/<run_id>`` 下的产物目录（尽力而为）。"""
        import shutil

        target = self._output_dir / "runs" / run_id
        if not target.is_dir():
            return
        try:
            shutil.rmtree(target)
        except OSError:
            pass

    def get_run(self, tenant_id: str, run_id: str) -> dict:
        self._ensure_seed(tenant_id)
        path = self._output_dir / "native" / tenant_id / f"{run_id}.json"
        data = self._read_json(path)
        if not data or data.get("tenant_id") != tenant_id:
            raise NotFoundError("chemflow molecule run", run_id)
        return data


__all__ = [
    "ChemFlowNative",
    "MOLECULE_PRESETS",
    "MOLECULE_ALIASES",
    "resolve_preset",
    "preset_names",
    "is_coordinate_spec",
]
