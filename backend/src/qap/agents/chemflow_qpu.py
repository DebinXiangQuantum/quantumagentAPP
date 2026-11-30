"""ChemFlow 真机（logicalcloud QPU）运行模块。

背景（用户诉求）：网页上新增一个「真机运行」入口——把已经跑完的分子轨迹里
导出的 UCCSD 门电路，真实提交到在线量子处理器，拿回**真实 job_id 与比特串
计数**，而不是只有 A100 态矢量采样。

流程（每一步都是真实动作，缺一步就如实报错，绝不伪造）：
1. ``skill_driver.py plan``：按与 VQE 相同的活性空间构造费米子哈密顿量的
   Pauli 分解，并做 qubit-wise 对易（QWC）分组。真机只能做计算基测量，
   要测 ``<P>`` 必须先按 P 的支撑做基变换（X→H；Y→RZ(-π/2)·H；Z/I→无门），
   同组所有项共用一次基变换和同一批比特串。
2. 每组：拟设线路（θ 为优化值）+ 基变换门 + 全比特 MEASURE → 提交真机 →
   轮询 → 读回 counts（cloud-observed）。
3. 由实测比特串算每项 ``<P>``，线性组合得 ``Σ c_P <P>``，并给出：
   - ``coefficient_coverage``：已覆盖的 Σ|c_P| 占比（< 1 时能量只是**部分和**）；
   - ``energy_stderr_hartree``：按组保留组内相关的统计标准误。

数据口径（见 AGENTS.md §1.3）：``counts`` / ``job_id`` / 排队与耗时是
``cloud-observed``；能量是**实测比特串**上的线性组合，不是态矢量的精确期望，
也不是「分布相似性」意义上的保真度。

失败行为：
- 无真机适配器 → :class:`ValidationFailed`；
- 该分子没有导出门电路（态制备合成精度不足）→ :class:`ValidationFailed`，
  提示先看 VQE 标签页的 ``circuit_note``；
- 计费拒绝（HTTP 402）→ :class:`~qap.agents.chemflow_skills.QpuInsufficientBalance`
  （消息含报价/余额，前端原样展示）。
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import math
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from qap.core.errors import NotFoundError, ValidationFailed

#: QWC 分组基变换：X → H；Y → RZ(-π/2) 再 H（与 GPU 采样模板同一口径）。
_Y_THETA = -math.pi / 2

#: 单次真机任务允许的 shots 上限（云端一次提交的采样数上限之外再加平台护栏）。
_MAX_SHOTS = 100_000

#: logicalcloud counts 键的比特序：**首字符 = 经典位 0 = 逻辑比特 0**（小端显示）。
#: 依据实测标定（2026-11-19，MQ02）：提交 ``X(0); X(2); MEASURE[0,1,2,3]``，1024/1024
#: 次返回键 "1010"（即比特 0 与比特 2 为 1）。因此这里**固定**用 lsb_first，
#: 不再用「HF 概率更大」的经验规则去猜——那会在噪声把分布抹平时选错比特序。
_BIT_ORDER = "lsb_first"


def _now_iso() -> str:
    return datetime.now(tz=UTC).isoformat()


def _circuit_fingerprint(operations: list[dict], n_qubits: int) -> str:
    """线路内容的稳定指纹（sha256）：用于「同一条线路复用运行记录」。

    只取**制备电路本身**（门序列 + 比特数），与测量分组无关；同一个 VQE 收敛态导出的
    lean/min 若内容一致就会得到同一个 fp，从而复用历史真机记录、不再重复消耗真机额度。
    """
    canon = json.dumps(
        {"n": int(n_qubits), "ops": operations},
        sort_keys=True, ensure_ascii=False, separators=(",", ":"),
    )
    return hashlib.sha256(canon.encode("utf-8")).hexdigest()[:32]


def _strip_measure(operations: list[dict]) -> list[dict]:
    """去掉原有 MEASURE（重新按分组基变换后统一追加）。"""
    return [op for op in operations if str(op.get("gate", "")).upper() != "MEASURE"]


def _basis_rotation(paulis: list[str]) -> list[dict]:
    """按分组签名生成本底变换门序列（X→H；Y→RZ(-π/2)+H；Z/I→无门）。"""
    ops: list[dict] = []
    for q, ch in enumerate(paulis):
        if ch == "X":
            ops.append({"gate": "H", "targets": [q]})
        elif ch == "Y":
            ops.append({"gate": "RZ", "targets": [q], "theta": _Y_THETA})
            ops.append({"gate": "H", "targets": [q]})
    return ops


def measurement_circuit(circuit: dict, paulis: list[str]) -> dict:
    """拟设线路 + 分组基变换 + 全比特 MEASURE（经典位 i ← 比特 i）。

    经典寄存器顺序固定为 qubit 0..n-1，因此后端 counts 键 ``key`` 的
    ``int(key, 2)`` 就是「比特 q 位于第 q 位」的整数索引（qiskit 显示顺序）。
    """
    n = int(circuit.get("qubits") or 0)
    if n < 1:
        raise ValidationFailed("circuit.qubits must be positive")
    if len(paulis) != n:
        raise ValidationFailed(f"measurement signature length {len(paulis)} != {n} qubits")
    operations = _strip_measure(list(circuit.get("operations") or []))
    if not operations:
        raise ValidationFailed("circuit has no operations to submit")
    operations.extend(_basis_rotation(paulis))
    operations.append({"gate": "MEASURE", "targets": list(range(n))})
    return {"qubits": n, "operations": operations}


def _index_of(key: str, bit_order: str) -> int:
    """counts 键 → 计算基索引（``bit_order`` 决定键的首字符是最高还是最低比特）。"""
    return int(key[::-1], 2) if bit_order == "lsb_first" else int(key, 2)


def _popcount(x: int) -> int:
    return bin(x).count("1")


def _term_sign(index: int, paulis: list[str]) -> int:
    """旋转后在测量基上的 ±1 因子。

    **counts 一定来自做过基变换的线路**：X 比特先加 H、Y 比特先加 RZ(-π/2)H，
    因此每个非恒等比特此时都表现为 Z 型 ±1，奇偶必须包含该比特的**全部支撑**
    （不只是字面上的 'Z'）。把 X/Y 当成恒等会得到 |<P>|=1 这种假结果
    （历史 bug：H₂ 的 XXXX/YYYY 项恒为 +1，能量偏 0.22 Ha）。
    """
    sign = 1
    for q, ch in enumerate(paulis):
        if ch != "I" and (index >> q) & 1:
            sign = -sign
    return sign


def group_energy(counts: dict[str, int], terms: list[list], n: int,
                 bit_order: str = _BIT_ORDER) -> dict:
    """单组实测 counts → 组能量贡献、每项 <P> 与组内统计方差。

    x_g(k) = Σ_{P in group} c_P · sign_P(k) 是「一个 shot 对组能量的贡献」，
    组贡献的样本均值即该组能量；标准误用 x_g 的样本方差除以 shots。
    组内各项共享同一批 shots（强相关），因此必须先合并再求方差。
    """
    shots = sum(int(v) for v in counts.values())
    if shots <= 0:
        raise ValidationFailed("counts are empty (0 shots)")
    per_term = [0.0] * len(terms)
    mean = 0.0
    sq = 0.0
    for key, cnt in counts.items():
        idx = _index_of(str(key), bit_order)
        x = 0.0
        for ti, (coeff, paulis) in enumerate(terms):
            sign = _term_sign(idx, paulis)
            per_term[ti] += float(cnt) * sign
            x += float(coeff) * sign
        mean += float(cnt) * x
        sq += float(cnt) * x * x
    mean /= shots
    var = max(sq / shots - mean * mean, 0.0)
    return {
        "energy": mean,
        "stderr": math.sqrt(var / shots),
        "expectations": [v / shots for v in per_term],
        "shots": shots,
    }


def _top_determinants(counts: dict[str, int], n: int, bit_order: str,
                      limit: int = 8) -> list[dict]:
    total = sum(int(v) for v in counts.values()) or 1
    rows = sorted(counts.items(), key=lambda kv: -int(kv[1]))[:limit]
    out = []
    for key, cnt in rows:
        idx = _index_of(str(key), bit_order)
        out.append({
            "bitstring": format(idx, f"0{n}b"),
            "count": int(cnt),
            "probability": int(cnt) / total,
            "occupation": [q for q in range(n) if (idx >> q) & 1],
        })
    return out


def _build_note(job_rows: list[dict], covered: float, all_abs: float,
                n_take: int, n_groups: int) -> str:
    """真机记录的口径说明：数据来源、系数覆盖率，以及深线路的退相干提醒。

    真机保真度随门数指数衰减（每多一个 2Q 门就乘一次门保真度），因此当路由
    编译报告里的 ``estimated_fidelity`` 偏低时必须显式提醒：此时 counts 的
    主体可能已被噪声抹平，实测能量不能当作化学精度结果。
    """
    coverage = (covered / all_abs) if all_abs else 0.0
    parts = [
        "counts/job_id 为真机实测（cloud-observed）；能量是已提交测量组上的实测线性组合，"
        f"系数覆盖率 {coverage:.1%}"
        + ("（完整哈密顿量）" if n_take == n_groups
           else f"（只测了前 {n_take}/{n_groups} 组，其余项未计入）")
    ]
    worst = None
    for row in job_rows:
        report = row.get("compile") or {}
        fid = report.get("estimated_fidelity")
        if isinstance(fid, (int, float)) and (worst is None or fid < worst):
            worst = float(fid)
    if worst is not None and worst < 0.9:
        parts.append(
            f"路由编译估计保真度 {worst:.1%}（门数越多衰减越快）——深线路在真机上"
            "会明显退相干，实测分布可能被噪声主导，不能达到化学精度；可减小活性空间/线路深度后重试")
    return "；".join(parts)


class ChemFlowQpu:
    """把分子轨迹的 UCCSD 线路提交真机并读回实测能量的执行器。"""

    def __init__(self, native, skills, output_dir: Path) -> None:
        self._native = native
        self._skills = skills
        self._dir = Path(output_dir) / "qpu"

    # ---------- 能力探测 ----------

    @property
    def available(self) -> bool:
        return bool(self._native) and bool(self._skills) and self._skills.has_qpu

    def backends(self) -> dict:
        """列出云端 QPU 后端（cloud-observed），附在线计数。"""
        if not self.available:
            return {"ok": False, "backends": [], "online": 0,
                    "error": "logicalcloud QPU adapter unavailable"}
        try:
            raw = self._skills._cloud_adapter.list_backends()  # noqa: SLF001 - 同包内部契约
        except Exception as exc:  # noqa: BLE001 - 云端异常如实上抛
            return {"ok": False, "backends": [], "online": 0,
                    "error": f"{type(exc).__name__}: {exc}"}
        items = []
        for item in raw:
            status = str(item.get("status") or "")
            items.append({
                "name": item.get("name"),
                "status": status,
                "type": item.get("type"),
                "qubits": item.get("qubits"),
                "chip_architecture": item.get("chip_architecture"),
                "online": status.lower() in ("active", "online", "idle"),
            })
        items.sort(key=lambda x: (not x["online"], str(x["name"])))
        return {"ok": True, "backends": items,
                "online": sum(1 for x in items if x["online"]), "error": None}

    # ---------- 测量计划 ----------

    async def plan(self, record: dict) -> dict:
        """向 driver 取该分子的 QWC 测量分组（活性空间口径与 VQE 一致）。"""
        payload = {
            "molecule": record.get("molecule"),
            "basis": record.get("basis") or "sto-3g",
            "charge": int(record.get("charge") or 0),
            "spin": int(record.get("spin") or 0),
            "active_n_orb": (record.get("active") or {}).get("n_orb"),
            "active_n_elec": (record.get("active") or {}).get("n_elec"),
        }
        result = await self._native._driver_call("plan", payload, timeout=300)  # noqa: SLF001
        if not result.get("ok"):
            raise ValidationFailed(
                f"measurement plan failed: {result.get('error') or 'unknown error'}")
        return result

    async def plan_summary(self, record: dict) -> dict:
        """测量分组摘要（给前端展示「共 N 组 / M 项」，不下发逐项系数）。"""
        plan = await self.plan(record)
        groups = plan.get("groups") or []
        return {
            "run_id": record.get("run_id"),
            "n_qubits": int(plan.get("n_qubits") or 0),
            "n_terms": int(plan.get("n_terms") or 0),
            "n_groups": len(groups),
            "groups": [
                {
                    "sig": int(g.get("sig") or 0),
                    "paulis": g.get("paulis") or [],
                    "abs_coeff_sum": float(g.get("abs_coeff_sum") or 0.0),
                    "n_terms": len(g.get("terms") or []),
                }
                for g in groups
            ],
            "note": plan.get("note"),
        }

    # ---------- 提交 ----------

    async def submit(self, tenant_id: str, record: dict, *, shots: int = 1024,
                     backend: str | None = None, groups: int = 1,
                     circuit_source: str = "lean") -> dict:
        """提交真机任务并返回落盘的真机运行记录。

        ``groups`` 是要提交的测量组数（1 = 只测对角组，最省）。每组是一次
        独立的真机 job，费用与排队时间按组累计。

        ``circuit_source`` 选择要上真机的线路：

        * ``lean``（默认，有则用）= 高压缩抗噪线路：态保真度 ≥0.99 且能量偏差 ≤1 mHa，
          两比特门最少；
        * ``min`` = 最小**等价**线路（保真度 1.000000，两比特门最少）；
        * ``ansatz`` = UCCSD 变分拟设本体。

        三者制备的是同一个 VQE 收敛态（lean 允许 ≤1 mHa 的截断偏差，已在备注中标注）。
        """
        source = str(circuit_source or "lean").strip().lower()
        if source not in ("lean", "min", "ansatz"):
            raise ValidationFailed(
                f"circuit_source must be 'lean'/'min'/'ansatz', got {circuit_source!r}")
        if not self.available:
            raise ValidationFailed("logicalcloud QPU adapter unavailable; cannot run on hardware")
        shots = int(shots)
        if shots < 1:
            raise ValidationFailed(f"shots must be a positive int, got {shots}")
        if shots > _MAX_SHOTS:
            raise ValidationFailed(f"shots={shots} exceeds the platform cap {_MAX_SHOTS}")

        vqe = record.get("vqe") or {}
        circuit = vqe.get("circuit") or {}
        circuit_used = "ansatz"
        _lean = vqe.get("circuit_lean") or {}
        _min = vqe.get("circuit_min") or {}
        if source == "lean" and _lean.get("operations"):
            circuit, circuit_used = _lean, "lean"
        elif source in ("lean", "min") and _min.get("operations"):
            # lean 缺失或显式选 min → 用最小等价线路；两者都缺失 → 回落 ansatz
            circuit, circuit_used = _min, "min"
        operations = circuit.get("operations") or []
        if not operations:
            raise ValidationFailed(
                "该运行没有可导出的门电路（VQE 标签页有 circuit_note 说明原因），"
                "无法提交真机")
        n_two_qubit = sum(
            1 for op in operations
            if str(op.get("gate", "")).upper() in ("CX", "CZ", "SWAP", "ECR", "RZX")
        )

        plan = await self.plan(record)
        all_groups = plan.get("groups") or []
        if not all_groups:
            raise ValidationFailed("measurement plan returned no groups")
        n_take = max(1, min(int(groups), len(all_groups)))
        chosen = all_groups[:n_take]
        n_qubits = int(plan.get("n_qubits") or circuit.get("qubits") or 0)

        # —— 线路复用：若这条线路（同样 run_id + backend + shots + 测量组数）已经跑过，
        # 直接返回历史真机记录，不再重复提交（省真机额度）。指纹只认电路内容，
        # 因此 lean/min 内容一致时会自然复用同一条记录。 ——
        fingerprint = _circuit_fingerprint(operations, n_qubits)
        for _cand in self.list_jobs(tenant_id):
            if (
                _cand.get("run_id") == record.get("run_id")
                and _cand.get("circuit_fingerprint") == fingerprint
                and _cand.get("shots") == shots
                and _cand.get("groups_requested") == n_take
                and _cand.get("backend") == (backend or "auto")
            ):
                try:
                    reused = self.get_job(tenant_id, str(_cand.get("job_id")))
                except NotFoundError:
                    reused = dict(_cand)
                reused["reused"] = True
                reused["reused_from"] = _cand.get("job_id")
                return reused

        begun = time.perf_counter()
        job_rows: list[dict] = []
        total_energy = 0.0
        total_var = 0.0
        covered = 0.0
        all_abs = sum(float(g.get("abs_coeff_sum") or 0.0) for g in all_groups)
        diag_counts: dict[str, int] | None = None
        # counts 比特序：真机标定固定为 lsb_first（见 _BIT_ORDER 注释），
        # 能量/HF 占比/行列式标注全部用同一口径。
        bit_order = _BIT_ORDER

        for gi, grp in enumerate(chosen):
            circ = measurement_circuit(circuit, list(grp.get("paulis") or []))
            sampled = await self._skills._sample_qpu(circ, shots, backend or "")  # noqa: SLF001
            counts = {str(k): int(v) for k, v in (sampled.get("counts") or {}).items()}
            if not counts:
                raise ValidationFailed(f"group {gi}: QPU returned no counts")
            # 比特序必须与记录里 hf_probability / top_determinants 用的一致
            # （历史 bug：这里没传 bit_order，默认 msb_first → 能量与 HF 占比两种口径）
            energy = group_energy(counts, grp.get("terms") or [], n_qubits,
                                  bit_order=bit_order)
            total_energy += energy["energy"]
            total_var += energy["stderr"] ** 2
            covered += float(grp.get("abs_coeff_sum") or 0.0)
            # 路由编译报告（lqmap）：物理比特/SWAP/两比特门/估计保真度。
            # 真机保真度对门数极其敏感，必须与 counts 一起如实展示。
            compile_report = None
            try:
                compile_report = getattr(
                    self._skills._cloud_adapter, "last_compile_report", None)  # noqa: SLF001
            except Exception:
                compile_report = None
            row = {
                "group": gi,
                "job_id": sampled.get("job_id"),
                "compile": compile_report,
                "paulis": grp.get("paulis"),
                "n_terms": len(grp.get("terms") or []),
                "abs_coeff_sum": float(grp.get("abs_coeff_sum") or 0.0),
                "shots": energy["shots"],
                "energy_hartree": energy["energy"],
                "energy_stderr_hartree": energy["stderr"],
                "duration_s": round(time.perf_counter() - begun, 3),
            }
            job_rows.append(row)
            if diag_counts is None and all(ch in ("I", "Z") for ch in (grp.get("paulis") or [])):
                diag_counts = counts

        # 比特序口径：由 _BIT_ORDER（MQ02 标定实测）固定，能量与 HF 占比共用。
        hf_prob = None
        hf_prob_alt = None
        if diag_counts:
            hf_mask = int(plan.get("hf_mask") or 0)
            total = sum(diag_counts.values()) or 1

            def _hf_prob(order: str) -> float:
                hits = 0
                for key, cnt in diag_counts.items():
                    if _index_of(str(key), order) == hf_mask:
                        hits += int(cnt)
                return hits / total

            hf_prob = _hf_prob(bit_order)
            # 反向解释的结果一并留档（审计用）：两种解释差异大说明结果已被噪声主导。
            hf_prob_alt = _hf_prob("msb_first" if bit_order == "lsb_first" else "lsb_first")

        record_id = str(job_rows[0].get("job_id") or f"qpu-{int(time.time())}")
        entry = {
            "job_id": record_id,
            "run_id": record.get("run_id"),
            "tenant_id": tenant_id,
            "molecule": record.get("molecule"),
            "formula": record.get("formula"),
            "backend": backend or "auto",
            "shots": shots,
            "n_qubits": n_qubits,
            "n_gates": len(operations),
            "n_two_qubit_gates": n_two_qubit,
            "circuit_fingerprint": fingerprint,
            "circuit_source": circuit_used,
            "circuit_source_note": {
                "lean": (record.get("vqe") or {}).get("circuit_lean_note"),
                "min": (record.get("vqe") or {}).get("circuit_min_note"),
                "ansatz": (record.get("vqe") or {}).get("circuit_note"),
            }.get(circuit_used),
            "gates_ansatz": len((vqe.get("circuit") or {}).get("operations") or []),
            "groups_requested": n_take,
            "groups_total": len(all_groups),
            "coefficient_coverage": (covered / all_abs) if all_abs > 0 else 0.0,
            "energy_hartree": total_energy,
            "energy_stderr_hartree": math.sqrt(total_var),
            "vqe_energy_hartree": vqe.get("vqe_energy"),
            "fci_energy_hartree": vqe.get("fci_energy"),
            "hf_energy_hartree": vqe.get("hf_energy"),
            "hf_probability": hf_prob,
            "hf_probability_alt": hf_prob_alt,
            "bit_order": bit_order,
            "bit_order_basis": "counts 键首字符=经典位 0=逻辑比特 0（MQ02 标定实测）",
            "top_determinants": _top_determinants(diag_counts, n_qubits, bit_order)
            if diag_counts else [],
            "counts": diag_counts,
            "jobs": job_rows,
            "duration_s": round(time.perf_counter() - begun, 3),
            "created": _now_iso(),
            "source": "cloud-observed",
            "note": _build_note(job_rows, covered, all_abs, n_take, len(all_groups)),
        }
        self._write(tenant_id, entry)
        return entry

    # ---------- 存取 ----------

    def _tenant_dir(self, tenant_id: str) -> Path:
        path = self._dir / tenant_id
        path.mkdir(parents=True, exist_ok=True)
        return path

    def _path(self, tenant_id: str, job_id: str) -> Path:
        safe = "".join(ch for ch in job_id if ch.isalnum() or ch in "-_.")[:120]
        if not safe:
            raise NotFoundError("QPU job", job_id)
        return self._tenant_dir(tenant_id) / f"{safe}.json"

    def _write(self, tenant_id: str, entry: dict) -> None:
        path = self._path(tenant_id, entry["job_id"])
        path.write_text(json.dumps(entry, ensure_ascii=False), encoding="utf-8")

    #: 种子租户：示例分子的真机运行记录（``<output_dir>/qpu/demo/``）。
    SEED_TENANT = "demo"

    def _ensure_seed(self, tenant_id: str) -> int:
        """首次访问时把示例真机运行记录复制给该租户（改写 tenant_id）。

        与分子轨迹种子同理：新账户打开「真机运行」标签时至少能看到一条**真实
        真机实测**记录（job_id / counts / 编译报告都是 cloud-observed），而不是
        空白页；之后用户自己的提交只写自己的目录。写好 ``.seeded`` 后不再注入。
        """
        if not tenant_id or tenant_id == self.SEED_TENANT:
            return 0
        target = self._dir / tenant_id
        marker = target / ".seeded"
        if marker.is_file():
            return 0
        seed_dir = self._dir / self.SEED_TENANT
        if not seed_dir.is_dir():
            return 0
        target.mkdir(parents=True, exist_ok=True)
        copied = 0
        for path in sorted(seed_dir.glob("*.json")):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            data["tenant_id"] = tenant_id
            data["seeded_from"] = self.SEED_TENANT
            (target / path.name).write_text(
                json.dumps(data, ensure_ascii=False), encoding="utf-8")
            copied += 1
        marker.write_text("seeded\n", encoding="utf-8")
        return copied

    def list_jobs(self, tenant_id: str) -> list[dict]:
        """按租户列出真机运行摘要（不含完整 counts，减小响应）。"""
        self._ensure_seed(tenant_id)
        directory = self._dir / tenant_id
        if not directory.is_dir():
            return []
        rows = []
        for path in sorted(directory.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            if data.get("tenant_id") != tenant_id:
                continue
            item = {k: v for k, v in data.items() if k != "counts"}
            rows.append(item)
        return rows

    def get_job(self, tenant_id: str, job_id: str) -> dict:
        path = self._path(tenant_id, job_id)
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise NotFoundError("QPU job", job_id) from exc
        if data.get("tenant_id") != tenant_id:
            raise NotFoundError("QPU job", job_id)
        return data

    def delete_job(self, tenant_id: str, job_id: str) -> None:
        path = self._path(tenant_id, job_id)
        if not path.is_file():
            raise NotFoundError("QPU job", job_id)
        path.unlink()

    def clear_jobs(self, tenant_id: str) -> int:
        directory = self._dir / tenant_id
        if not directory.is_dir():
            return 0
        try:
            (directory / ".seeded").write_text("cleared\n", encoding="utf-8")
        except OSError:
            pass
        removed = 0
        for path in directory.glob("*.json"):
            try:
                path.unlink()
                removed += 1
            except OSError:
                continue
        return removed


__all__ = ["ChemFlowQpu", "measurement_circuit", "group_energy"]
