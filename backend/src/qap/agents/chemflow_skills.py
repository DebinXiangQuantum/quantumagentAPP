"""ChemFlow skills 的可执行执行器与运行轨迹存储。

本模块把 ``bundled_plugins/chemflow/runtime/plugin/skills/*/SKILL.md`` 声明的
量子化学技能，落成"在 logicalcloud 真机上真实跑一次分子模拟，并逐步骤记录
运行轨迹"的能力：

- :func:`list_skills`：解析技能目录（name/description），供 Agent 发现；
- :class:`ChemFlowSkills`：一次 ``run`` = 选技能 → PySCF 经典基准 → 生成 HF
  参考态线路 → logicalcloud 真机采样（或离线 Aer 仿真）→ 校验真机 counts →
  按占据数基对角元判读能量。每一步都写入一份 JSONL 运行轨迹，并写一份
  ``<run_id>.json`` 索引（含 tenant、状态、job_id、能量、轨迹路径）。

安全边界：本模块不读取任何密钥；真机凭据只由注入的 logicalcloud 适配器
在提交时使用（密钥来源于进程环境 / secrets 目录）。化学计算在 App 自带
的 Python 3.11 运行时子进程内完成，QAP 后端环境无需安装 PySCF。
"""

from __future__ import annotations

import asyncio
import json
import re
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from qap.core.clock import utcnow_iso
from qap.core.errors import NotFoundError, ValidationFailed

#: 分发到计算节点执行的态矢量采样脚本模板（占位符在提交前替换）
_SIM_TEMPLATE = Path(__file__).with_name("gpu_statevector_sim.py.tmpl")


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()

# 常见"氢化物"命名：第 16/17 族元素的氢化物把 H 写在前（H2O / H2S / HF …），
# 其余元素（Li、Be、He 等）按"金属/中心原子在前"写（LiH / BeH2 / HeH）。
_H_FIRST_GROUPS = {"O", "S", "Se", "Te", "F", "Cl", "Br", "I"}
_SUBSCRIPT = str.maketrans("0123456789", "₀₁₂₃₄₅₆₇₈₉")


def molecule_formula(molecule: str, charge: int = 0) -> str:
    """把坐标串（如 ``"O 0 0 0; H 0 0.757 0.587; H 0 -0.757 0.587"``）压成
    化学式（如 ``"H₂O"``）。用于运行轨迹页等处的“分子名”展示。"""
    symbols: list[str] = []
    for chunk in molecule.replace("\n", ";").split(";"):
        parts = chunk.strip().split()
        if parts:
            symbols.append(parts[0])
    if not symbols:
        return molecule.strip()
    order: list[str] = []
    counts: dict[str, int] = {}
    for sym in symbols:
        if sym not in counts:
            order.append(sym)
            counts[sym] = 0
        counts[sym] += 1
    if len(order) == 2 and "H" in order:
        other = order[0] if order[1] == "H" else order[1]
        order = ["H", other] if other in _H_FIRST_GROUPS else [other, "H"]
    body = "".join(
        sym + (str(counts[sym]).translate(_SUBSCRIPT) if counts[sym] > 1 else "")
        for sym in order
    )
    if charge > 0:
        body += ("⁺" if charge == 1 else str(charge).translate(_SUBSCRIPT) + "⁺")
    elif charge < 0:
        mag = -charge
        body += ("⁻" if mag == 1 else str(mag).translate(_SUBSCRIPT) + "⁻")
    return body


def _parse_skill_file(path: Path) -> dict | None:
    """从 SKILL.md 的 YAML frontmatter 提取 name/description（轻量解析）。"""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return None
    name = None
    description = None
    if text.startswith("---"):
        end = text.find("\n---", 3)
        if end >= 0:
            front = text[3:end]
            for line in front.splitlines():
                line = line.strip()
                if line.startswith("name:"):
                    name = line.split(":", 1)[1].strip()
                elif line.startswith("description:"):
                    description = line.split(":", 1)[1].strip()
    return {
        "id": path.parent.name,
        "name": name or path.parent.name,
        "description": description or "",
    }


def list_skills(skills_dir: Path) -> list[dict]:
    """列举技能目录下所有 ``*/SKILL.md``（按目录名排序，稳定）。"""
    if not skills_dir.is_dir():
        return []
    skills = []
    for child in sorted(skills_dir.iterdir()):
        if not child.is_dir():
            continue
        skill_md = child / "SKILL.md"
        if not skill_md.is_file():
            continue
        parsed = _parse_skill_file(skill_md)
        if parsed:
            skills.append(parsed)
    return skills


@dataclass
class _Paths:
    python: Path
    driver: Path
    skills_dir: Path
    output_dir: Path


class QpuInsufficientBalance(ValidationFailed):
    """真机提交被 billing 拒绝（HTTP 402 余额不足）。

    携带解析出的报价/当前余额/后端，供上层决定"降级到 A100"等策略；消息
    本身已包含 ``HTTP 402 余额不足：...预估 ¥x，当前余额 ¥y``，不再出现空 detail。
    """

    def __init__(self, message: str, *, backend: str | None = None,
                 shots: int | None = None, quoted: float | None = None,
                 balance: float | None = None) -> None:
        # 错误码单列（qpu_insufficient_balance → HTTP 402），前端据此区分
        # 「余额不足」与普通参数校验失败，并把报价/余额直接展示给用户。
        super().__init__(message)
        self.code = "qpu_insufficient_balance"
        self.backend = backend
        self.shots = shots
        self.quoted = quoted
        self.balance = balance


_QUOTED_RE = re.compile(r"预估费用\s*¥\s*([0-9]+(?:\.[0-9]+)?)")
_BALANCE_RE = re.compile(r"当前可用\s*¥\s*([0-9]+(?:\.[0-9]+)?)")
_SHOTS_RE = re.compile(r"shots\s*=\s*(\d+)")


def _is_insufficient_balance(exc: Exception) -> bool:
    """判断异常是否为 logicalcloud 的 HTTP 402 余额不足。"""
    status = getattr(getattr(exc, "response", None), "status_code", None)
    if status == 402:
        return True
    text = f"{exc} {getattr(exc, 'args', '')}"
    return ("402" in text) or ("余额不足" in text) or (
        str(getattr(exc, "error_type", "") or "") in {"insufficient_balance", "payment_required"}
    )


def _normalize_qpu_error(exc: Exception, *, backend: str | None, shots: int | None) -> Exception:
    """把底层 SDK 异常归一化：402 余额不足→QpuInsufficientBalance（含报价/余额），
    其它→带非空 detail 的 ValidationFailed（绝不吞成空字符串）。"""
    raw = str(exc).strip()
    if not raw:
        # 兜底：有些 SDK 异常 str 为空，退到 args / repr，避免空 detail。
        args = getattr(exc, "args", ())
        raw = " ".join(str(a) for a in args).strip() or repr(exc)
    if _is_insufficient_balance(exc):
        q = _QUOTED_RE.search(raw)
        b = _BALANCE_RE.search(raw)
        sh = _SHOTS_RE.search(raw)
        quoted_val = float(q.group(1)) if q else None
        balance_val = float(b.group(1)) if b else None
        shots_val = int(sh.group(1)) if sh else shots
        parts = ["HTTP 402 余额不足"]
        if backend:
            parts[0] += f"（QPU '{backend}'）"
        if quoted_val is not None:
            parts.append(f"预估 ¥{quoted_val:.2f}")
        if shots_val is not None:
            parts.append(f"shots={shots_val}")
        if balance_val is not None:
            parts.append(f"当前余额 ¥{balance_val:.2f}")
        parts.append("充值后可重试")
        msg = ": ".join([parts[0], "，".join(parts[1:])])
        return QpuInsufficientBalance(
            msg, backend=backend, shots=shots_val, quoted=quoted_val, balance=balance_val
        )
    return ValidationFailed(f"QPU 提交失败：{type(exc).__name__}: {raw}")


class ChemFlowSkills:
    """ChemFlow 技能执行器（子进程 + 真机适配器，无跨调用可变状态）。"""

    def __init__(
        self,
        python: Path,
        driver: Path,
        skills_dir: Path,
        output_dir: Path,
        *,
        cloud_adapter: Any | None = None,
        node_registry: Any | None = None,
        worker_client_factory: Any | None = None,
        timeout_seconds: float = 1800.0,
        poll_interval: float = 2.0,
    ) -> None:
        # 注意：venv 内的 python 是符号链接；resolve() 会跳回基础解释器，
        # 丢失 venv 的 site-packages（chemflow 将不可导入），因此只展开 ~。
        self._paths = _Paths(
            python=python.expanduser(),
            driver=driver.expanduser().resolve(),
            skills_dir=skills_dir.expanduser().resolve(),
            output_dir=output_dir.expanduser().resolve(),
        )
        self._cloud_adapter = cloud_adapter
        self._node_registry = node_registry
        self._worker_client_factory = worker_client_factory
        self._timeout = timeout_seconds
        self._poll_interval = poll_interval

    # ---------- 发现 ----------

    @classmethod
    def discover(
        cls,
        config,
        base_dir: Path,
        *,
        cloud_adapter: Any | None = None,
        node_registry: Any | None = None,
        worker_client_factory: Any | None = None,
        data_dir: Path | None = None,
    ) -> "ChemFlowSkills | None":
        """按 App 自带插件布局发现运行时；找不到则返回 None（不影响启动）。"""
        if not getattr(config, "enabled", False):
            return None
        bundled = base_dir / "bundled_plugins/chemflow"
        python = bundled / ".venv/bin/python"
        driver = bundled / "chemflow_plugin/skill_driver.py"
        skills_dir = bundled / "runtime/plugin/skills"
        if not (python.is_file() and driver.is_file() and skills_dir.is_dir()):
            return None
        from qap.core.paths import resolve_data_dir, resolve_under_data_root

        root = Path(data_dir) if data_dir is not None else resolve_data_dir(base_dir)
        output_dir = resolve_under_data_root(config.output_dir, base_dir, root)
        return cls(
            python,
            driver,
            skills_dir,
            output_dir,
            cloud_adapter=cloud_adapter,
            node_registry=node_registry,
            worker_client_factory=worker_client_factory,
            timeout_seconds=float(getattr(config, "timeout_seconds", 1800.0)),
        )

    @property
    def available(self) -> bool:
        return self._paths.python.is_file() and self._paths.driver.is_file()

    @property
    def has_qpu(self) -> bool:
        """是否注入了 logicalcloud 适配器（真机提交能力）。"""
        return self._cloud_adapter is not None

    @property
    def has_gpu(self) -> bool:
        """是否存在在线且配置了执行端点的 GPU 计算节点。"""
        return bool(self._gpu_node_ids())

    def skills(self) -> list[dict]:
        return list_skills(self._paths.skills_dir)

    # ---------- 子进程 ----------

    async def _driver(self, command: str, payload: dict) -> dict:
        env = {
            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
            "PYTHONUNBUFFERED": "1",
            "OMP_NUM_THREADS": "1",
        }
        try:
            process = await asyncio.create_subprocess_exec(
                str(self._paths.python),
                str(self._paths.driver),
                command,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                env=env,
            )
        except OSError as exc:
            raise ValidationFailed(f"cannot start ChemFlow skill driver: {exc}") from exc
        try:
            stdout, stderr = await asyncio.wait_for(
                process.communicate(json.dumps(payload, ensure_ascii=False).encode()),
                timeout=self._timeout,
            )
        except asyncio.TimeoutError as exc:
            process.kill()
            await process.communicate()
            raise ValidationFailed(
                f"ChemFlow skill driver '{command}' timed out after {self._timeout:g}s"
            ) from exc
        text = stdout.decode("utf-8", errors="replace").strip()
        if not text:
            raise ValidationFailed(
                f"ChemFlow skill driver '{command}' produced no output: "
                f"{stderr.decode('utf-8', errors='replace')[:500]}"
            )
        try:
            result = json.loads(text.splitlines()[-1])
        except json.JSONDecodeError as exc:
            raise ValidationFailed(
                f"ChemFlow skill driver '{command}' returned non-JSON output: {text[:300]}"
            ) from exc
        return result

    # ---------- 真机 ----------

    def _select_backend(self, requested: str | None) -> str:
        if not self.has_qpu:
            raise ValidationFailed("logicalcloud adapter unavailable; cannot sample QPU")
        backends = self._cloud_adapter.list_backends()
        if requested:
            for item in backends:
                if item.get("name") == requested:
                    return requested
            raise ValidationFailed(f"unknown logicalcloud backend {requested!r}")
        for item in backends:
            if item.get("status") == "active" and item.get("type") in (None, "real_qpu"):
                return str(item.get("name"))
        raise ValidationFailed("no active logicalcloud QPU backend is available")

    async def _sample_qpu(self, circuit: dict, shots: int, backend: str) -> dict:
        adapter = self._cloud_adapter
        try:
            job = await asyncio.to_thread(adapter.submit, circuit, shots, backend)
        except Exception as exc:  # noqa: BLE001 - 归一化：402→QpuInsufficientBalance（带报价/余额）
            raise _normalize_qpu_error(exc, backend=backend, shots=shots) from exc
        job_id = getattr(job, "job_id", None)
        deadline = time.monotonic() + self._timeout
        last = None
        while True:
            info = await asyncio.to_thread(adapter.poll, job)
            last = info
            status = str(info.get("status") or "").lower()
            if status in ("completed", "finished", "done"):
                break
            if status in ("failed", "error", "cancelled"):
                raise ValidationFailed(f"QPU job {job_id} ended {status}: {info}")
            if time.monotonic() > deadline:
                raise ValidationFailed(f"QPU job {job_id} timed out; last status {info}")
            await asyncio.sleep(self._poll_interval)
        counts = await asyncio.to_thread(adapter.result_counts, job)
        return {"job_id": job_id, "counts": counts, "status": last}

    # ---------- GPU 计算节点采样 ----------

    def _gpu_node_ids(self) -> list[str]:
        registry = self._node_registry
        if registry is None:
            return []
        ids = []
        for node_id in registry.code_capable_ids():
            node = registry.find(node_id)
            if node is not None and getattr(node, "kind", None) == "gpu":
                ids.append(node_id)
        # 优先 A100（当前唯一在线 GPU）
        ids.sort(key=lambda item: 0 if "a100" in item.lower() else 1)
        return ids

    async def _sample_gpu(
        self, circuit: dict, shots: int, *, node_id: str | None = None, seed: int = 0
    ) -> dict:
        """把态矢量采样脚本分发到 GPU 计算节点真实执行，读回 counts。"""
        registry = self._node_registry
        if registry is None:
            raise ValidationFailed("node registry unavailable; cannot use GPU sampling")
        candidates = self._gpu_node_ids()
        if node_id:
            if node_id not in candidates:
                raise ValidationFailed(f"GPU node {node_id!r} is unavailable (offline/no exec endpoint)")
            target = node_id
        elif candidates:
            target = candidates[0]
        else:
            raise ValidationFailed("no online GPU compute node with an exec endpoint")
        url = registry.exec_endpoint(target)
        template = _SIM_TEMPLATE.read_text(encoding="utf-8")
        code = (
            template.replace("__CIRCUIT_JSON__", json.dumps(circuit))
            .replace("__SHOTS__", str(int(shots)))
            .replace("__SEED__", str(int(seed)))
        )
        if self._worker_client_factory is not None:
            client = self._worker_client_factory(url)
        else:
            from qap.compute.worker_client import NodeWorkerClient

            client = NodeWorkerClient(url)
        try:
            result = await client.execute(code, timeout_s=min(self._timeout, 300.0), packages=[])
        except Exception as exc:  # WorkerUnreachable / GpuCredentialRejected
            raise ValidationFailed(f"GPU node {target} dispatch failed: {exc}") from exc
        finally:
            close = getattr(client, "aclose", None)
            if close is not None:
                try:
                    await close()
                except Exception:
                    pass
        stdout = str(result.get("stdout") or "")
        payload = None
        for line in stdout.splitlines():
            if line.startswith("RESULT "):
                try:
                    payload = json.loads(line[len("RESULT "):])
                except json.JSONDecodeError:
                    payload = None
        if result.get("exit_code") != 0 or not payload or not payload.get("ok"):
            detail = payload.get("error") if payload else str(result.get("stderr") or "")[:400]
            raise ValidationFailed(
                f"GPU node {target} simulation failed (exit={result.get('exit_code')}): {detail}"
            )
        return {
            "counts": {str(k): int(v) for k, v in payload["counts"].items()},
            "node_id": target,
            "compute_device": payload.get("device"),
            "compute_backend": payload.get("backend"),
            "execution": {
                "exit_code": result.get("exit_code"),
                "duration_ms": result.get("duration_ms"),
                "peak_rss_mb": result.get("peak_rss_mb"),
                "timed_out": result.get("timed_out"),
            },
        }

    # ---------- 运行 + 轨迹 ----------

    def _run_dir(self) -> Path:
        return self._paths.output_dir / "trajectories"

    def _index_path(self, run_id: str) -> Path:
        return self._run_dir() / f"{run_id}.json"

    def _traj_path(self, run_id: str) -> Path:
        return self._run_dir() / f"{run_id}.jsonl"

    async def run(
        self,
        *,
        run_id: str,
        tenant_id: str,
        skill_id: str,
        molecule: str,
        basis: str = "sto-3g",
        charge: int = 0,
        spin: int = 0,
        active_n_orb: int | None = None,
        active_n_elec: int | None = None,
        points: int = 15,
        shots: int = 1024,
        backend: str | None = None,
        sampler: str = "gpu",
    ) -> dict:
        """执行一次技能运行，逐步写入轨迹，返回运行摘要。

        ``sampler``：``gpu``（默认，分发到 GPU 计算节点态矢量采样）、
        ``lqcloud``（logicalcloud 真机）或 ``aer``（本机离线仿真，仅验证管线）。
        """
        directory = self._run_dir()
        directory.mkdir(parents=True, exist_ok=True)
        traj_path = self._traj_path(run_id)
        index_path = self._index_path(run_id)
        started = _now_iso()
        steps: list[dict] = []

        def record(step: str, status: str, **data: Any) -> None:
            entry = {"seq": len(steps) + 1, "ts": _now_iso(), "step": step,
                     "status": status, **data}
            steps.append(entry)
            with traj_path.open("a", encoding="utf-8") as stream:
                stream.write(json.dumps(entry, ensure_ascii=False) + "\n")

        def write_index(status: str, **extra: Any) -> dict:
            summary = {
                "run_id": run_id,
                "tenant_id": tenant_id,
                "skill_id": skill_id,
                "molecule": molecule,
                "formula": molecule_formula(molecule, charge),
                "charge": charge,
                "spin": spin,
                "basis": basis,
                "sampler": sampler,
                "backend": backend,
                "shots": shots,
                "status": status,
                "created": started,
                "finished": _now_iso(),
                "trajectory_path": str(traj_path),
                "step_count": len(steps),
                **extra,
            }
            index_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2),
                                  encoding="utf-8")
            return summary

        catalog = {item["id"]: item for item in self.skills()}
        if skill_id not in catalog:
            record("validate_skill", "failed", error=f"unknown skill {skill_id!r}",
                   available=sorted(catalog))
            return write_index("failed", error=f"unknown skill {skill_id!r}")
        skill = catalog[skill_id]
        record("select_skill", "ok", skill=skill)

        # 1) PySCF 势能面扫描（能量-距离曲线）+ 平衡参考态线路
        try:
            prepared = await self._driver("scan", {
                "molecule": molecule, "basis": basis, "charge": charge, "spin": spin,
                "active_n_orb": active_n_orb, "active_n_elec": active_n_elec,
                "points": int(points),
            })
        except ValidationFailed as exc:
            record("classical_benchmark", "failed", error=str(exc))
            return write_index("failed", error=str(exc))
        if not prepared.get("ok"):
            record("classical_benchmark", "failed", error=prepared.get("error"),
                   detail=prepared.get("detail"))
            return write_index("failed", error=prepared.get("error"))
        scan = prepared.get("scan") or {}
        record(
            "classical_benchmark", "ok",
            sector=prepared.get("sector"),
            energies_hartree=prepared.get("energies_hartree"),
            circuit_qubits=prepared.get("circuit", {}).get("qubits"),
            scan=scan,
        )

        # 2) 采样：GPU 计算节点（默认本阶段）/ logicalcloud 真机 / 离线仿真
        circuit = prepared["circuit"]
        job_id = None
        compute = None
        degrade_reason: str | None = None
        try:
            if sampler == "gpu":
                sample = await self._sample_gpu(circuit, shots, node_id=backend)
                compute = {
                    "node_id": sample["node_id"],
                    "device": sample.get("compute_device"),
                    "backend": sample.get("compute_backend"),
                    "execution": sample.get("execution"),
                }
                backend = sample["node_id"]
                record("gpu_simulate", "ok", node_id=sample["node_id"],
                       device=sample.get("compute_device"),
                       compute_backend=sample.get("compute_backend"),
                       shots=shots, counts=sample["counts"],
                       execution=sample.get("execution"))
                counts = sample["counts"]
            elif sampler == "lqcloud":
                backend_name = self._select_backend(backend)
                backend = backend_name
                record("select_backend", "ok", backend=backend_name)
                try:
                    sample = await self._sample_qpu(circuit, shots, backend_name)
                    record("qpu_submit", "ok", job_id=sample["job_id"],
                           backend=backend_name, shots=shots,
                           counts=sample["counts"], status=sample["status"])
                    counts = sample["counts"]
                    job_id = sample["job_id"]
                except QpuInsufficientBalance as exc:
                    # 真机余额不足（HTTP 402）→ 不中断，自动降级到 A100 态矢量采样，
                    # 并在轨迹/摘要里如实标注"因余额不足从真机降级"。
                    degrade_reason = str(exc)
                    record("qpu_degraded", "warn", reason=degrade_reason,
                           quoted_yuan=exc.quoted, balance_yuan=exc.balance,
                           shots=shots, backend=backend_name, fallback_sampler="gpu")
                    try:
                        sample = await self._sample_gpu(circuit, shots, node_id=None)
                    except Exception as exc2:  # noqa: BLE001
                        message = (
                            f"真机余额不足（{degrade_reason}）且 A100 降级采样也失败："
                            f"{type(exc2).__name__}: {exc2}"
                        )
                        record("sample", "failed", error=message, sampler=sampler,
                               backend=backend, shots=shots)
                        return write_index("failed", error=message, sampler=sampler,
                                           backend=backend, degrade_reason=degrade_reason)
                    backend = sample["node_id"]
                    compute = {
                        "node_id": sample["node_id"],
                        "device": sample.get("compute_device"),
                        "backend": sample.get("compute_backend"),
                        "execution": sample.get("execution"),
                        "degraded": True,
                        "degraded_from": "lqcloud",
                        "degrade_reason": degrade_reason,
                        "quoted_yuan": exc.quoted,
                        "balance_yuan": exc.balance,
                    }
                    record("gpu_simulate", "ok", node_id=sample["node_id"],
                           device=sample.get("compute_device"),
                           compute_backend=sample.get("compute_backend"),
                           shots=shots, counts=sample["counts"],
                           execution=sample.get("execution"),
                           degraded_from="lqcloud", reason=degrade_reason)
                    counts = sample["counts"]
                    job_id = None
            else:
                sim = await self._driver("simulate", {"circuit": circuit, "shots": shots})
                if not sim.get("ok"):
                    record("simulate", "failed", error=sim.get("error"))
                    return write_index("failed", error=sim.get("error"))
                record("simulate", "ok", shots=shots, counts=sim["counts"],
                       source=sim.get("source"))
                counts = sim["counts"]
        except Exception as exc:  # 采样失败（节点离线/超时/其它）如实记录，不伪造数据
            message = (f"{type(exc).__name__}: {exc}" if str(exc).strip()
                       else f"{type(exc).__name__}: {exc!r}")
            record("sample", "failed", error=message, sampler=sampler,
                   backend=backend, shots=shots)
            return write_index("failed", error=message, sampler=sampler, backend=backend,
                               degrade_reason=degrade_reason)

        # 3) 判读：按占据数基对角元从 counts 导出能量
        try:
            analysis = await self._driver("analyze", {"prepared": prepared, "counts": counts})
        except ValidationFailed as exc:
            record("analyze", "failed", error=str(exc))
            return write_index("failed", error=str(exc))
        if not analysis.get("ok"):
            record("analyze", "failed", error=analysis.get("error"))
            return write_index("failed", error=analysis.get("error"))
        record(
            "analyze", "ok",
            measured_energy_hartree=analysis["measured_energy_hartree"],
            hf_state_probability=analysis["hf_state_probability"],
            top_determinants=analysis["top_determinants"][:5],
            method_note=analysis.get("method_note"),
        )

        classical = prepared.get("energies_hartree") or {}
        hf = classical.get("hf")
        measured = analysis["measured_energy_hartree"]
        delta = None if hf is None else measured - hf
        record(
            "critic_verdict", "ok",
            hf_energy_hartree=hf, measured_energy_hartree=measured,
            delta_vs_hf_hartree=delta,
            fci_energy_hartree=classical.get("fci"),
            verdict=(
                "measured HF-reference energy reproduced within shot noise"
                if delta is not None and abs(delta) < 5e-2
                else "measured energy deviates from HF reference; inspect noise/backend"
            ),
        )

        summary = write_index(
            "succeeded",
            scan=scan,
            sampler=sampler,
            compute=compute,
            degraded=bool(degrade_reason),
            degrade_reason=degrade_reason,
            job_id=job_id,
            measured_energy_hartree=measured,
            hf_state_probability=analysis["hf_state_probability"],
            energies_hartree=classical,
            delta_vs_hf_hartree=delta,
            counts=counts if len(counts) <= 64 else {"_truncated": True, "n_keys": len(counts)},
        )
        record("report", "ok", trajectory_path=str(traj_path), run_id=run_id)
        return summary

    # ---------- 轨迹查询（按租户隔离） ----------

    def list_runs(self, tenant_id: str) -> list[dict]:
        directory = self._run_dir()
        if not directory.is_dir():
            return []
        summaries = []
        for path in sorted(directory.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            if data.get("tenant_id") == tenant_id:
                summaries.append(data)
        return summaries

    def get_run(self, tenant_id: str, run_id: str) -> dict:
        path = self._index_path(run_id)
        if not path.is_file():
            raise NotFoundError(f"chemflow trajectory {run_id!r} not found")
        data = json.loads(path.read_text(encoding="utf-8"))
        if data.get("tenant_id") != tenant_id:
            raise NotFoundError(f"chemflow trajectory {run_id!r} not found")
        trajectory = []
        traj_path = self._traj_path(run_id)
        if traj_path.is_file():
            for line in traj_path.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line:
                    try:
                        trajectory.append(json.loads(line))
                    except json.JSONDecodeError:
                        continue
        return {"summary": data, "trajectory": trajectory}


__all__ = ["ChemFlowSkills", "list_skills"]
