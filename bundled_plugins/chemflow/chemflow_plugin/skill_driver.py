"""ChemFlow skill driver（在 App 自带的 Python 3.11 运行时内执行）。

由 ``qap.agents.chemflow_skills`` 以子进程方式调用：从 stdin 读入一段
JSON 请求，向 stdout 写回一段 JSON 结果。全部化学计算（PySCF）都在此
进程内完成，因此不把 PySCF 依赖混入 QAP 后端环境；真机采样则由调用方
（后端）经 logicalcloud 适配器提交，driver 只负责生成线路与判读计数。

两个子命令（请求 ``{"command": ...}``）：

- ``prepare``：构建分子 → RHF/MP2/CCSD/CCSD(T)/FCI 经典基准 → 生成 HF
  参考态的 v6 线路 JSON（仅 X + MEASURE）。返回经典能量、自旋扇区、线路
  以及判读所需的单/双电子积分（小块 MO 基）。
- ``analyze``：给定 prepare 结果与真机/模拟 counts，按占据数基对角化
  得到每条量测比特串的行列式能量，按计数加权求 ``<H>_diag`` 与 HF 态
  概率，作为"云端量测导出的能量估计"（诚实标注：非完整 VQE 期望）。

诚实边界：本 driver 不生成、不读取任何密钥；真机凭据只存在于后端进程
并仅在提交时使用。
"""

from __future__ import annotations

import json
import sys
import time


def _fail(message: str, *, detail: str | None = None) -> dict:
    return {"ok": False, "error": message, "detail": detail}


def _normalize_atoms(atoms: str) -> str:
    """pyscf 接受换行分隔的原子坐标；把分号规范为换行。"""
    return atoms.replace(";", "\n").strip()


def _spin_orbital(index: int, n_orb: int) -> tuple[int, int]:
    """自旋轨道索引 → (空间轨道, 自旋 0=alpha/1=beta)。

    与 chemflow ``build_circuit`` 的编号一致：0..n_orb-1 为 alpha 块，
    n_orb..2*n_orb-1 为 beta 块。
    """
    return index % n_orb, 0 if index < n_orb else 1


def _determinant_energy(occ: list[int], h1, eri, ecore: float, n_orb: int) -> float:
    """单一行列式（占据数基对角元）的能量。

    E = ecore + Σ_i h1[p_i,p_i]
            + 1/2 Σ_{i,j} [ (p_i p_i | p_j p_j) - δ_{s_i,s_j}(p_i p_j | p_j p_i) ]。
    """
    energy = ecore
    for index in occ:
        p, _ = _spin_orbital(index, n_orb)
        energy += float(h1[p][p])
    for index in occ:
        p, spin_p = _spin_orbital(index, n_orb)
        for other in occ:
            q, spin_q = _spin_orbital(other, n_orb)
            coulomb = float(eri[p][p][q][q])
            exchange = float(eri[p][q][q][p]) if spin_p == spin_q else 0.0
            energy += 0.5 * (coulomb - exchange)
    return energy



def _pauli_from_integrals(h1, eri, ecore, n_orb, n_alpha, n_beta,
                          h1_terms, eri_terms, tol: float = 1e-12):
    """由积分直接做 Jordan–Wigner 代数展开，得到 Pauli 串（不建 2^n 矩阵）。

    与 ``_pauli_decomposition``（把哈密顿量铺成 2^n × 2^n 复矩阵再做张量变换）
    数学等价，但内存从 O(4^n) 降到 O(非零项数)：12 比特时 268 MB → 几 MB，
    使「不缩小活性空间、只压缩表示」成为可能。

    返回 (terms, note)：terms 形如 [[coeff, ["Z","I",...]], ...]，比特 0 在首位。
    """
    from chemflow.impls.jw import ladder as _ladder, product as _prod

    count = 2 * n_orb
    acc: dict[str, complex] = {}
    if abs(ecore) > 1e-14:
        acc["I" * count] = complex(ecore)

    def _add(op: dict[str, complex], factor: float) -> None:
        for word, value in op.items():
            acc[word] = acc.get(word, 0j) + factor * value

    for p, q, c in h1_terms:            # a†_p a_q
        _add(_prod(_ladder(p, count, True), _ladder(q, count, False)), float(c))
    for p, q, rr, ss, c in eri_terms:   # 0.5·c·a†_p a†_rr a_ss a_q
        op = _prod(_prod(_prod(_ladder(p, count, True), _ladder(rr, count, True)),
                        _ladder(ss, count, False)), _ladder(q, count, False))
        _add(op, 0.5 * float(c))

    terms: list[list] = []
    dropped = 0
    for word, coeff in acc.items():
        if abs(coeff) <= tol:
            dropped += 1
            continue
        terms.append([float(coeff.real), list(word)])
    note = (f"JW 代数展开得到 {len(terms)} 个 Pauli 串（O(n^4) 级），"
            f"未构建 2^n 稠密矩阵（n={count} 时省 {4 ** count * 16 / 1e6:.0f} MB）")
    return terms, note


def _expect_on_bitstring(terms: list, mask: int, n: int) -> float:
    """Pauli 串在单个计算基态 |mask> 上的期望值（用于自检：应等于 HF 对角元）。"""
    total = 0.0
    for coeff, paulis in terms:
        sign = 1.0
        for q, ch in enumerate(paulis):
            if ch == "I":
                continue
            if ch in "XY":
                sign = 0.0
                break
            if (mask >> q) & 1:
                sign = -sign
        total += coeff * sign
    return total


def _pauli_decomposition(hq, n: int, tol: float = 1e-8) -> list[list]:
    """把 2^n × 2^n 厄米矩阵分解为 Pauli 串（快速张量变换实现）。

    与逐项 np.kron 的朴素实现数学等价，但复杂度由 O(4^n · 8^n) 降到 O(n · 4^n)：
    对每个比特，把 (row_bit_q, col_bit_q) 两条轴与单比特 Pauli 基做双线性收缩，
    直接得到该比特的 Pauli 指数轴。n=10 的分解由分钟级降到亚秒级，
    使更大活性空间（n_orb≥5，10+ 量子比特）的 UCCSD-VQE 可行。

    P 以 [p0, p1, ..., p_{n-1}] 表示（p_q ∈ {'I','X','Y','Z'}，下标 q 为比特 q，
    与计算基索引 index = Σ bit_q·2^q 一致）。系数 c_P = Tr(P·hq) / 2^n。
    返回 [[coeff, ["Z","I",...]], ...]，已丢弃 |c_P| ≤ tol 的项。
    """
    import numpy as np

    dim = 1 << n
    one = np.array([
        [[1, 0], [0, 1]],
        [[0, 1], [1, 0]],
        [[0, -1j], [1j, 0]],
        [[1, 0], [0, -1]],
    ], dtype=complex)  # p 顺序: I, X, Y, Z
    # 索引 index = Σ bit_q·2^q；C 序 reshape 后 bit n-1 在最外层，
    # 故先转置成 [row_bit0, col_bit0, row_bit1, col_bit1, ...] 的交错顺序。
    A = np.asarray(hq, dtype=complex).reshape([2] * n + [2] * n)
    perm: list[int] = []
    for q in range(n):
        perm.append(n - 1 - q)          # row bit q
        perm.append(n + (n - 1 - q))    # col bit q
    A = np.transpose(A, perm)
    A4 = A.reshape([4] * n)             # s_q = 2*row_bit_q + col_bit_q
    # U[p, s] = <row_bit=, col_bit=| P_p >；注意 c_P = Tr(P·hq)/N 使用的是
    # hq[b, a]（迹配对），故 P 的行对应 A 的列、列对应 A 的行。
    U = np.empty((4, 4), dtype=complex)
    for p in range(4):
        for s in range(4):
            row, col = s // 2, s % 2
            U[p, s] = one[p, col, row]
    c = A4
    for _ in range(n):
        c = np.tensordot(c, U, axes=([0], [1]))
    c = c / dim
    labels = "IXYZ"
    terms: list[list] = []
    for idx in np.argwhere(np.abs(c) > tol):
        p = tuple(int(x) for x in idx)
        terms.append([float(c[p].real), [labels[x] for x in p]])
    return terms

def prepare(request: dict) -> dict:
    from chemflow.impls.pyscf_impls import (
        active_from_scf,
        build_molecule,
        classical_energy,
        fci_pyscf,
    )
    from chemflow.runtime.artifacts import ArtifactStore
    from chemflow.types import ActiveSpaceSpec, ElectronicModel

    atoms = _normalize_atoms(str(request.get("molecule") or ""))
    if not atoms:
        return _fail("molecule is required (e.g. 'H 0 0 0; H 0 0 0.74')")
    basis = str(request.get("basis") or "sto-3g")
    charge = int(request.get("charge") or 0)
    spin = int(request.get("spin") or 0)  # 2S = n_alpha - n_beta
    store = ArtifactStore()
    model = ElectronicModel(basis=basis)
    data = build_molecule(atoms, model, store, charge=charge, spin=spin)

    active_n_orb = request.get("active_n_orb")
    active_n_elec = request.get("active_n_elec")
    if active_n_orb:
        if active_n_elec is None:
            return _fail("active_n_elec is required when active_n_orb is set")
        data = active_from_scf(data, int(active_n_elec), int(active_n_orb), store)
    sector = data.sector
    n_orb, n_alpha, n_beta = sector.n_orb, sector.n_alpha, sector.n_beta

    energies: dict[str, float | None] = {}
    for method in ("hf", "mp2", "ccsd", "ccsd_t"):
        try:
            energies[method] = float(classical_energy(data, method, store))
        except Exception as exc:  # 某些小体系可能不支持某方法
            energies[method] = None
            energies.setdefault("_notes", {})
            energies["_notes"][method] = f"{type(exc).__name__}: {exc}"  # type: ignore[index]
    try:
        energies["fci"] = float(fci_pyscf(data, store)[0])
    except Exception as exc:
        energies["fci"] = None
        energies.setdefault("_notes", {})
        energies["_notes"]["fci"] = f"{type(exc).__name__}: {exc}"  # type: ignore[index]

    h1 = store.get(data.hamiltonian.h1_ref)
    eri = store.get(data.hamiltonian.h2_ref)
    ecore = float(data.hamiltonian.ledger.total().value)

    # HF 参考态线路：占据 n_alpha 个最低 alpha 轨道与 n_beta 个最低 beta 轨道。
    hf_occ = [*range(n_alpha), *range(n_orb, n_orb + n_beta)]
    n_qubits = 2 * n_orb
    operations: list[dict] = [{"gate": "X", "targets": [q]} for q in hf_occ]
    operations.append({"gate": "MEASURE", "targets": list(range(n_qubits))})

    return {
        "ok": True,
        "molecule": atoms,
        "basis": basis,
        "charge": charge,
        "spin": spin,
        "sector": {"n_orb": n_orb, "n_alpha": n_alpha, "n_beta": n_beta},
        "hf_occupation": hf_occ,
        "energies_hartree": energies,
        "hamiltonian": {
            "ecore": ecore,
            "h1": h1.tolist(),
            "eri": eri.tolist(),
        },
        "circuit": {"qubits": n_qubits, "operations": operations},
        "measurement": {
            "basis": "computational",
            "bit_order": "reversed",  # counts string[::-1][i] = 自旋轨道 i 的占据
            "n_qubits": n_qubits,
        },
    }


def analyze(request: dict) -> dict:
    prepared = request.get("prepared") or {}
    counts = request.get("counts") or {}
    if not prepared.get("ok"):
        return _fail("prepared payload missing or invalid")
    if not isinstance(counts, dict) or not counts:
        return _fail("counts are required to analyze a run")
    hamiltonian = prepared["hamiltonian"]
    h1 = hamiltonian["h1"]
    eri = hamiltonian["eri"]
    ecore = float(hamiltonian["ecore"])
    sector = prepared["sector"]
    n_orb = int(sector["n_orb"])
    hf_occ = set(int(q) for q in prepared["hf_occupation"])
    hf_key = "".join("1" if q in hf_occ else "0" for q in range(2 * n_orb))[::-1]

    total = 0
    weighted_energy = 0.0
    hf_count = 0
    determinants: list[tuple[str, int, float]] = []
    for key, raw in counts.items():
        shots = int(raw)
        if shots <= 0:
            continue
        bits = str(key).replace(" ", "")
        if len(bits) != 2 * n_orb:
            return _fail(f"counts key {key!r} length != {2 * n_orb} qubits")
        reversed_bits = bits[::-1]
        occ = [index for index, bit in enumerate(reversed_bits) if bit == "1"]
        energy = _determinant_energy(occ, h1, eri, ecore, n_orb)
        total += shots
        weighted_energy += energy * shots
        if bits == hf_key:
            hf_count += shots
        determinants.append((bits, shots, energy))
    if total == 0:
        return _fail("counts contain no positive samples")
    determinants.sort(key=lambda item: item[1], reverse=True)
    return {
        "ok": True,
        "shots": total,
        "measured_energy_hartree": weighted_energy / total,
        "hf_state_probability": hf_count / total,
        "hf_state_key": hf_key,
        "top_determinants": [
            {"bitstring": bits, "count": shots, "probability": shots / total,
             "diagonal_energy_hartree": energy}
            for bits, shots, energy in determinants[:10]
        ],
        "method_note": (
            "云端量测导出的能量估计：按占据数基对角元对真机 counts 加权，"
            "非完整 VQE 期望；噪声决定子会略微抬高相对 HF 的值"
        ),
    }


def _parse_atoms(atoms: str) -> list[tuple[str, float, float, float]]:
    """把 pyscf 原子串解析为 [(symbol, x, y, z)]。支持 ';' 或换行分隔。"""
    entries = []
    for chunk in atoms.replace(";", "\n").splitlines():
        parts = chunk.split()
        if len(parts) < 4:
            continue
        entries.append((parts[0], float(parts[1]), float(parts[2]), float(parts[3])))
    return entries


def _emit_atoms(entries: list[tuple[str, float, float, float]]) -> str:
    return "\n".join(f"{s} {x:.6f} {y:.6f} {z:.6f}" for s, x, y, z in entries)


def scan(request: dict) -> dict:
    """沿锚点原子→移动原子的键做一维扫描，输出能量-距离曲线（经典基准）。

    PySCF 在有效坐标下逐点计算 HF / CCSD(T) / FCI，形成可绘制的势能面曲线；
    equilibrium 结构同时返回 reference 线路，供后端做一次 GPU/真机采样佐证。
    """
    import math

    from chemflow.impls.pyscf_impls import build_molecule, classical_energy, fci_pyscf
    from chemflow.runtime.artifacts import ArtifactStore
    from chemflow.types import ElectronicModel

    atoms = _normalize_atoms(str(request.get("molecule") or ""))
    if not atoms:
        return _fail("molecule is required")
    entries = _parse_atoms(atoms)
    if len(entries) < 2:
        return _fail("scan requires at least two atoms")
    basis = str(request.get("basis") or "sto-3g")
    charge = int(request.get("charge") or 0)
    spin = int(request.get("spin") or 0)
    n_points = max(3, min(41, int(request.get("points") or 7)))
    anchor = int(request.get("anchor") or 0)
    moving = int(request.get("moving") or 1)
    if not (0 <= anchor < len(entries) and 0 <= moving < len(entries) and anchor != moving):
        return _fail("invalid anchor/moving atom index")

    a_sym, ax, ay, az = entries[anchor]
    m_sym, mx, my, mz = entries[moving]
    dx, dy, dz = mx - ax, my - ay, mz - az
    d0 = math.sqrt(dx * dx + dy * dy + dz * dz)
    if d0 < 1e-6:
        return _fail("anchor and moving atoms coincide")
    ux, uy, uz = dx / d0, dy / d0, dz / d0
    start = float(request.get("start") or 0.6 * d0)
    stop = float(request.get("stop") or 1.8 * d0)

    # 大分子全空间 FCI 极慢（决定子数指数增长）；允许只算 HF/CCSD(T) 得到
    # 真实 PES 曲线而不做 FCI（fci 字段置 null），避免任意分子把流水线卡死。
    compute_fci = request.get("compute_fci", True) is not False

    store = ArtifactStore()
    model = ElectronicModel(basis=basis)
    curve = []
    for i in range(n_points):
        t = start + (stop - start) * i / (n_points - 1)
        moved = list(entries)
        moved[moving] = (m_sym, ax + ux * t, ay + uy * t, az + uz * t)
        point_atoms = _emit_atoms(moved)
        try:
            data = build_molecule(point_atoms, model, store, charge=charge, spin=spin)
            hf = float(classical_energy(data, "hf", store))
            fci = float(fci_pyscf(data, store)[0]) if compute_fci else None
            try:
                ccsd_t = float(classical_energy(data, "ccsd_t", store))
            except Exception:
                ccsd_t = None
            curve.append({"distance_angstrom": round(t, 4), "hf": hf,
                          "ccsd_t": ccsd_t, "fci": fci})
        except Exception as exc:  # 扫描点不可算（几何过近等）→ 跳过但记录
            curve.append({"distance_angstrom": round(t, 4), "hf": None,
                          "ccsd_t": None, "fci": None,
                          "error": f"{type(exc).__name__}: {exc}"})

    prepared = prepare(request)
    if not prepared.get("ok"):
        return prepared
    prepared["scan"] = {
        "coordinate": {
            "anchor_index": anchor, "moving_index": moving,
            "anchor_symbol": a_sym, "moving_symbol": m_sym,
            "equilibrium_distance_angstrom": round(d0, 4),
            "start_angstrom": round(start, 4), "stop_angstrom": round(stop, 4),
            "points": n_points,
        },
        "series": curve,
    }
    return prepared


def vqe(request: dict) -> dict:
    """UCCSD-VQE：在活性空间上构建费米子哈密顿量 + UCCSD 拟设，变分优化基态能量。

    这是真正的含纠缠变分线路：|ψ(θ)> = Π_i exp(θ_i (T_i - T_i†)) |HF>，
    对 singles/doubles 激发用 BFGS 最小化 <ψ|H|ψ>。返回优化能量、FCI 参考、
    参数与收敛历史（energy_history）。全部经典数值计算（numpy/scipy），
    结果真实可复现，不伪造成本或真机数据。
    """
    import itertools

    import numpy as np
    from scipy.linalg import expm
    from scipy.optimize import minimize

    from chemflow.impls.pyscf_impls import (
        active_from_scf,
        build_molecule,
        classical_energy,
        fci_pyscf,
    )
    from chemflow.runtime.artifacts import ArtifactStore
    from chemflow.types import ElectronicModel

    atoms = _normalize_atoms(str(request.get("molecule") or ""))
    if not atoms:
        return _fail("molecule is required")
    basis = str(request.get("basis") or "sto-3g")
    charge = int(request.get("charge") or 0)
    spin = int(request.get("spin") or 0)
    store = ArtifactStore()
    data = build_molecule(atoms, ElectronicModel(basis=basis), store, charge=charge, spin=spin)
    a_orb = request.get("active_n_orb")
    a_elec = request.get("active_n_elec")
    if a_orb:
        if a_elec is None:
            return _fail("active_n_elec is required when active_n_orb is set")
        data = active_from_scf(data, int(a_elec), int(a_orb), store)
    max_iter = max(20, min(2000, int(request.get("max_iter") or 300)))

    sector = data.sector
    n_orb, n_alpha, n_beta = sector.n_orb, sector.n_alpha, sector.n_beta
    if n_orb < 1 or (n_alpha + n_beta) < 1:
        return _fail("empty active space")
    h1 = np.array(store.get(data.hamiltonian.h1_ref), dtype=float)
    eri = np.array(store.get(data.hamiltonian.h2_ref), dtype=float)  # chemist (pq|rs)
    ecore = float(data.hamiltonian.ledger.total().value)
    n = 2 * n_orb

    def spin_of(i: int) -> int:
        return i // n_orb

    def ann(mask: int, p: int):
        if not (mask >> p) & 1:
            return None
        sign = -1 if (mask & ((1 << p) - 1)).bit_count() % 2 else 1
        return sign, mask & ~(1 << p)

    def cre(mask: int, p: int):
        if (mask >> p) & 1:
            return None
        sign = -1 if (mask & ((1 << p) - 1)).bit_count() % 2 else 1
        return sign, mask | (1 << p)

    def h1so(p: int, q: int) -> float:
        return float(h1[p % n_orb, q % n_orb]) if spin_of(p) == spin_of(q) else 0.0

    def eriso(p: int, q: int, r: int, s: int) -> float:
        if spin_of(p) == spin_of(q) and spin_of(r) == spin_of(s):
            return float(eri[p % n_orb, q % n_orb, r % n_orb, s % n_orb])
        return 0.0

    alphas = list(range(n_orb))
    betas = [n_orb + i for i in range(n_orb)]
    dets: list[int] = []
    for ac in itertools.combinations(alphas, n_alpha):
        for bc in itertools.combinations(betas, n_beta):
            mask = 0
            for i in ac:
                mask |= 1 << i
            for i in bc:
                mask |= 1 << i
            dets.append(mask)
    dets.sort()
    dim = len(dets)
    idx = {m: i for i, m in enumerate(dets)}
    if dim == 0 or dim > 4096:  # 安全上限：活性空间过大时拒绝（避免 OOM/超时）
        return _fail(f"active space determinant dimension {dim} unsupported (max 4096)")

    # 只遍历**非零**单/双电子积分：整块 n^4 里绝大多数元素为 0（自旋约束 + 对称性），
    # 预筛后建哈密顿量的内层循环从 n^4 降到「非零积分个数」，12 比特下快 5~10 倍。
    _h1_terms = [(p, q, c) for p in range(n) for q in range(n)
                 if (c := h1so(p, q)) != 0.0]
    _eri_terms = [(p, q, rr, ss, c)
                  for p in range(n) for q in range(n)
                  for rr in range(n) for ss in range(n)
                  if (c := eriso(p, q, rr, ss)) != 0.0]

    H = np.zeros((dim, dim))
    for j, mask in enumerate(dets):
        for p, q, c in _h1_terms:
            r1 = ann(mask, q)
            if r1 is None:
                continue
            s1, m1 = r1
            r2 = cre(m1, p)
            if r2 is None:
                continue
            s2, m2 = r2
            H[idx[m2], j] += c * s1 * s2
        for p, q, rr, ss, c in _eri_terms:
            r1 = ann(mask, q)
            if r1 is None:
                continue
            a1, m1 = r1
            r2 = ann(m1, ss)
            if r2 is None:
                continue
            a2, m2 = r2
            r3 = cre(m2, rr)
            if r3 is None:
                continue
            a3, m3 = r3
            r4 = cre(m3, p)
            if r4 is None:
                continue
            a4, m4 = r4
            H[idx[m4], j] += 0.5 * c * a1 * a2 * a3 * a4
    H = (H + H.T) / 2.0

    # 量子比特哈密顿量（2^n 嵌入）→ Pauli 分解，供有限 shots 全能量测量（含非对角项）。
    # light=True 时跳过（用于成本曲线的轻量计时，不算门电路/Pauli 分解）。
    light = bool(request.get("light"))
    if light:
        pauli_terms = []
        pauli_note = "light mode: Pauli 分解已跳过"
    else:
        # 用 Jordan–Wigner 代数展开直接得到 Pauli 串（O(n^4) 个词），
        # 不再把哈密顿量铺成 2^n × 2^n 复矩阵再做变换：
        #   n=12 时 2^n 矩阵要 268 MB（n=14 就要 4.3 GB），代数展开只要几 MB，
        #   同样的活性空间、同样的矩阵元，资源占用降一个数量级。
        pauli_terms, pauli_note = _pauli_from_integrals(
            h1, eri, ecore, n_orb, n_alpha, n_beta, _h1_terms, _eri_terms)

    hf_mask = 0
    for i in range(n_alpha):
        hf_mask |= 1 << i
    for i in range(n_beta):
        hf_mask |= 1 << (n_orb + i)
    hi = idx[hf_mask]
    hf_energy = float(H[hi, hi] + ecore)
    # 自检：用 Pauli 串在 HF 行列式上算期望值，必须等于 HF 对角元。
    # 不一致说明代数展开有误 → 小体系回退稠密分解；大体系如实省略 Pauli 分解。
    if pauli_terms:
        _e_hf = _expect_on_bitstring(pauli_terms, hf_mask, n)
        if abs(_e_hf - hf_energy) > 1e-6:
            if n <= 10:
                _Hq = np.zeros((1 << n, 1 << n), dtype=complex)
                for _j, _mj in enumerate(dets):
                    for _k, _mk in enumerate(dets):
                        if H[_j, _k] != 0.0:
                            _Hq[_mj, _mk] = H[_j, _k]
                pauli_terms = _pauli_decomposition(_Hq, n)
                if abs(ecore) > 1e-12:
                    pauli_terms.append([float(ecore), ["I"] * n])
                pauli_note = "algebraic expansion failed self-check; dense 2^n decomposition used"
            else:
                pauli_terms = []
                pauli_note = (f"Pauli 分解自检未通过（HF 对角元差 {abs(_e_hf - hf_energy):.2e}），"
                              "已省略 Pauli 项；VQE 能量/曲线仍有效（采样回退态矢量）")
        else:
            pauli_note += f"；HF 对角元自检通过（差 {abs(_e_hf - hf_energy):.1e} Ha）"
    eigvals = np.linalg.eigvalsh(H)
    fci_energy = float(eigvals[0] + ecore)

    occ = [i for i in range(n) if (hf_mask >> i) & 1]
    vir = [i for i in range(n) if not (hf_mask >> i) & 1]

    def op_single(i: int, a: int) -> np.ndarray:
        O = np.zeros((dim, dim))
        for j, mask in enumerate(dets):
            r1 = ann(mask, i)
            if r1 is None:
                continue
            s1, m1 = r1
            r2 = cre(m1, a)
            if r2 is None:
                continue
            s2, m2 = r2
            O[idx[m2], j] += s1 * s2
        return O - O.T

    def op_double(i: int, j: int, a: int, b: int) -> np.ndarray:
        O = np.zeros((dim, dim))
        for k, mask in enumerate(dets):
            r1 = ann(mask, i)
            if r1 is None:
                continue
            s1, m1 = r1
            r2 = ann(m1, j)
            if r2 is None:
                continue
            s2, m2 = r2
            r3 = cre(m2, b)
            if r3 is None:
                continue
            s3, m3 = r3
            r4 = cre(m3, a)
            if r4 is None:
                continue
            s4, m4 = r4
            O[idx[m4], k] += s1 * s2 * s3 * s4
        return O - O.T

    # 生成元按 UCCSD 拟设顺序排列：单激发（同自旋）→ 双激发（自旋多重度一致）。
    # 每个生成元记为 (标签, 行列式基矩阵, 湮灭轨道, 产生轨道)，后两者用于把
    # exp(θG) 逐项编译成真实门电路（Jordan–Wigner + Pauli 旋转 + CX 阶梯）。
    generators: list[tuple[str, np.ndarray, tuple[int, ...], tuple[int, ...]]] = []
    for i in occ:
        for a in vir:
            if spin_of(i) == spin_of(a):
                generators.append((f"s{i}->{a}", op_single(i, a), (i,), (a,)))
    for i, j in itertools.combinations(occ, 2):
        for a, b in itertools.combinations(vir, 2):
            if sorted([spin_of(i), spin_of(j)]) == sorted([spin_of(a), spin_of(b)]):
                generators.append((f"d{i}{j}->{a}{b}", op_double(i, j, a, b), (i, j), (a, b)))

    psi0 = np.zeros(dim)
    psi0[hi] = 1.0
    gmats = [g[1] for g in generators]
    gmeta = [(g[2], g[3]) for g in generators]  # (holes, particles)，供线路编译
    history: list[float] = []

    # ---- 快速指数门应用（等价于 expm(θG)，快 2~3 个数量级）----
    # 单激发/双激发生成元 G 在行列式基里都是「互不相交的 2×2 旋转块」：
    # 每个行列式最多映射到唯一伙伴，故 G² 为对角矩阵（块内 -1，其余 0）。
    # 于是 exp(θG) = I + sinθ·G + (1-cosθ)·G²（块内正确，块外为单位），
    # 每次作用只需一次稀疏乘加 O(nnz(G))，不必做 dim×dim 的矩阵指数。
    # 这使 12 比特（n_orb=6）活性空间的 UCCSD 变分优化从「十几分钟」降到「几秒」。
    _gsparse: list = []
    _g2diag: list = []
    _fast_ok = True
    try:
        from scipy.sparse import csr_matrix as _csr

        for _G in gmats:
            _S = _csr(_G)
            _G2 = (_S @ _S).toarray()
            _d = np.diag(_G2).copy()
            # 只有 G² 严格对角（块内 -1）时上式才精确；否则回退 expm。
            if not np.allclose(_G2, np.diag(_d), atol=1e-10):
                _fast_ok = False
                break
            _gsparse.append(_S)
            _g2diag.append(_d)
    except Exception:  # noqa: BLE001
        _fast_ok = False
    if not _fast_ok:
        _gsparse, _g2diag = [], []

    def _apply_ansatz(params) -> "np.ndarray":
        psi = psi0.copy()
        if _fast_ok:
            for th, S, d in zip(params, _gsparse, _g2diag):
                if th == 0.0:
                    continue
                psi = psi + np.sin(th) * (S @ psi) + (1.0 - np.cos(th)) * (d * psi)
        else:
            for th, G in zip(params, gmats):
                psi = expm(th * G) @ psi
        return psi

    def energy(params):
        psi = _apply_ansatz(params)
        value = float(np.real(psi.conj() @ (H @ psi)) + ecore)
        history.append(value)
        return value

    if not generators:
        vqe_energy = hf_energy
        params_list: list[float] = []
        converged = True
        nfev = 0
    else:
        result = minimize(energy, np.zeros(len(generators)), method="BFGS",
                          options={"maxiter": max_iter})
        vqe_energy = float(result.fun)
        params_list = [float(x) for x in result.x]
        converged = bool(result.success)
        nfev = int(result.nfev)

    # 收敛历史：保留首个 + 每次改进点 + 末值，最多 ~120 点
    curve: list[float] = []
    best = float("inf")
    for e in history:
        if e < best - 1e-10:
            best = e
            curve.append(round(e, 10))
    if history and history[-1] not in curve[-1:]:
        curve.append(round(history[-1], 10))
    if len(curve) > 120:
        step = len(curve) / 120.0
        curve = [curve[int(i * step)] for i in range(120)] + [curve[-1]]

    state_vector = None
    circuit_kind = None
    circuit_min = None
    circuit_min_note = None
    circuit_min_state_vector = None
    circuit_lean = None
    circuit_lean_note = None
    circuit_lean_state_vector = None
    circuit_metrics: list[dict] = []
    if light:
        circuit = None
        circuit_kind = "none"
        circuit_note = "light mode: circuit export skipped"
    else:
        # ---- 导出优化后的 UCCSD 线路为门电路（供有限 shots 采样） ----
        psi = _apply_ansatz(params_list)
        psi_full = np.zeros(2 ** n, dtype=complex)
        for i, mk in enumerate(dets):
            psi_full[mk] = psi[i]
        _pnorm = float(np.linalg.norm(psi_full))
        if _pnorm > 0:
            psi_full = psi_full / _pnorm
        circuit = None
        circuit_note = None
        try:
            from qiskit import QuantumCircuit as _QC, transpile as _transpile  # type: ignore
            from qiskit.quantum_info import Statevector as _SV  # type: ignore
            from qiskit.circuit.library import UCRYGate as _UCRY, RYGate as _RY  # type: ignore
            _basis = ["x", "h", "rx", "ry", "rz", "cx"]

            def _fid_of(_qc):
                return float(abs(np.vdot(psi_full, _SV(_qc).data)) ** 2)

            def _energy_of(_qc):
                """候选线路制备的态的**能量**（行列式基，含 ecore）——截断是否伤能量看它。"""
                try:
                    _psi = _SV(_qc).data
                    _w = np.asarray(_psi)[dets]
                    _nn = float(np.linalg.norm(_w))
                    if _nn <= 0:
                        return None
                    _w = _w / _nn
                    return float(np.real(_w.conj() @ (H @ _w)) + ecore)
                except Exception:  # noqa: BLE001
                    return None

            def _real_view(_vec):
                # 若态向量与某个实向量仅差一个整体相位，返回其实表示；否则返回 None。
                # （矩阵元/ansatz 均为实，分子优化态几乎总是实向量，仅含数值噪声虚部）
                _idx = int(np.argmax(np.abs(_vec)))
                if abs(_vec[_idx]) < 1e-12:
                    return None
                _rot = _vec * np.exp(-1j * np.angle(_vec[_idx]))
                if float(np.max(np.abs(_rot.imag))) <= 1e-7:
                    return _rot.real
                return None

            def _build_real_prep(_vec, _n):
                # 精确真实振幅态制备（Möttönen/Shende 均匀受控 Ry 递推）：
                # 自顶向下求各级角度、自底向上施加，仅产生 ry/cx（转译到基组后）。
                # 对任意实振幅态严格保真度=1，规避 qiskit StatePreparation 等距合成
                # 分解在部分（稀疏/近退化）态上翻转相对符号、保真度<1 的问题。
                _v = np.asarray(_vec, dtype=float).copy()
                _nrm = float(np.linalg.norm(_v))
                if _nrm <= 0:
                    raise ValueError("zero state vector")
                _v = _v / _nrm
                _stages = []
                _vv = _v.copy()
                for _level in range(_n, 0, -1):
                    _q = _level - 1
                    _half = 2 ** _q
                    _a = _vv[:_half]
                    _b = _vv[_half:]
                    _stages.append((_q, [float(t) for t in 2 * np.arctan2(_b, _a)]))
                    _vv = np.sqrt(_a * _a + _b * _b)
                _c = _QC(_n)
                for _q, _th in reversed(_stages):
                    _c.append(_UCRY(_th), [_q] + list(range(_q)))
                return _c

            def _build_sparse_prep(_vec, _n):
                # 稀疏态精确制备（逐层“分级受控 Ry”，按支撑集剪枝）：
                # 对每个受控分支只在振幅非零处发门；当某层只剩单分支时退化为普通 X/Ry，
                # 因此门数 ≈ O(支撑数·n) 而非 2^n。用于“在保真度允许下尽量缩减门数”。
                # 相对相位（振幅符号）严格保留：仅当 bi≈0 且 ai>0（θ=0）时省略该 Ry。
                _v = np.asarray(_vec, dtype=float).copy()
                _nrm = float(np.linalg.norm(_v))
                if _nrm <= 0:
                    raise ValueError("zero state vector")
                _vv = _v / _nrm
                _lvl_data = []
                for _q in range(_n - 1, -1, -1):
                    _half = 2 ** _q
                    _a = _vv[:_half].copy()
                    _b = _vv[_half:].copy()
                    _lvl_data.append((_q, _a, _b))
                    _vv = np.sqrt(_a * _a + _b * _b)
                _prune = 1e-12
                _c = _QC(_n)
                for _q, _a, _b in reversed(_lvl_data):
                    _half = 2 ** _q
                    _live = [i for i in range(_half)
                             if not (abs(_a[i]) <= _prune and abs(_b[i]) <= _prune)]
                    if len(_live) == 1:
                        _i = _live[0]
                        _ai, _bi = _a[_i], _b[_i]
                        if abs(_ai) <= _prune:
                            _c.x(_q)
                        elif abs(_bi) <= _prune:
                            pass
                        else:
                            _c.ry(float(2 * np.arctan2(_bi, _ai)), _q)
                        continue
                    for _i in _live:
                        _ai, _bi = _a[_i], _b[_i]
                        if abs(_bi) <= _prune and _ai > 0:
                            continue
                        _th = float(2 * np.arctan2(_bi, _ai))
                        _zeros = [c for c in range(_q) if not (_i >> c) & 1]
                        for c in _zeros:
                            _c.x(c)
                        if _q == 0:
                            _c.ry(_th, _q)
                        else:
                            _c.append(_RY(_th).control(_q), list(range(_q)) + [_q])
                        for c in _zeros:
                            _c.x(c)
                return _c

            # 目标保真度（可经 request 调整；默认 0.99：允许在保真度允许下尽量缩减门数）
            _fid_target = float(request.get("circuit_fidelity_target") or 0.99)
            _fid_target = max(0.5, min(1.0, _fid_target))

            # 0) **UCCSD 变分拟设本体**：HF 参考态 + ∏_k exp(θ_k G_k)。
            #    每个 exp(θ_k G_k) 用 Jordan–Wigner 展开成若干对易 Pauli 词，
            #    逐词实现为「基变换 → CX 阶梯 → Rz(-4θ·Im c_P) → CX 逆 → 基变换逆」，
            #    与 chemflow 核心 chemflow/backends/circuits.py 的 UCCSD 编译口径一致。
            #    优化出来的 θ 直接成为线路里的旋转角 —— 画出来的就是当初被优化的那条拟设，
            #    而不是把收敛态重新编译成态制备线路。
            def _build_uccsd_ansatz(_thetas):
                from chemflow.impls.jw import ladder as _ladder, product as _prod
                from chemflow.quantum.pauli import rotation_circuit as _rotc

                _qc = _QC(n)
                for _q in occ:  # HF 参考态：占据自旋轨道置 1
                    _qc.x(_q)
                for _th, (_holes, _parts) in zip(_thetas, gmeta):
                    if abs(float(_th)) < 1e-14:
                        continue  # exp(0)=I，跳过零角度的整段旋转（不改变线路语义）
                    _expanded = {"I" * n: 1}
                    # 与矩阵算符一致的作用顺序：先产生粒子，再湮灭空穴（空穴逆序）
                    for _index, _create in [*((_p, True) for _p in _parts),
                                            *((_h, False) for _h in reversed(tuple(_holes)))]:
                        _expanded = _prod(_expanded, _ladder(_index, n, _create))
                    for _word, _coeff in _expanded.items():
                        if abs(_coeff.imag) < 1e-14:
                            continue
                        _support = [k for k, ch in enumerate(_word) if ch != "I"]
                        _rc = _rotc(_word)
                        _qc.compose(_rc, inplace=True)
                        for _ctrl in _support[:-1]:
                            _qc.cx(_ctrl, _support[-1])
                        _qc.rz(-4.0 * float(_th) * float(_coeff.imag), _support[-1])
                        for _ctrl in reversed(_support[:-1]):
                            _qc.cx(_ctrl, _support[-1])
                        _qc.compose(_rc.inverse(), inplace=True)
                return _qc

            # 汇总候选线路：(tag, transpiled_circuit, fidelity, ngates)
            _cand: list[tuple] = []

            def _n2q(_qc) -> int:
                """两比特门数量：真机上噪声几乎全部来自这里，是抗噪优化的一级指标。"""
                return sum(1 for _ins in _qc.data if len(_ins.qubits) == 2)

            if n <= 14:
                try:
                    _cA = _build_uccsd_ansatz(params_list)
                    # 抗噪：多组 level/seed 转译，按「两比特门 → 总门数」取最优
                    _best = None
                    for _lvl in (3, 2, 1):
                        for _seed in (0, 1, 2):
                            try:
                                _t = _transpile(_cA, basis_gates=_basis,
                                                optimization_level=_lvl,
                                                seed_transpiler=_seed)
                            except Exception:
                                continue
                            _key = (_n2q(_t), len(_t.data), _t.depth())
                            if _best is None or _key < _best[0]:
                                _best = (_key, _t)
                    if _best is not None:
                        _t = _best[1]
                        _cand.append(("uccsd-ansatz", _t, _fid_of(_t), len(_t.data)))
                except Exception:
                    pass

            # 1) 精确：实振幅态制备（保真度恒为 1）
            _rv = _real_view(psi_full)
            if _rv is not None and n <= 14:
                try:
                    _c0 = _build_real_prep(_rv, n)
                    _t = _transpile(_c0, basis_gates=_basis, optimization_level=1, seed_transpiler=0)
                    _cand.append(("real-ucry", _t, _fid_of(_t), len(_t.data)))
                except Exception:
                    pass

            # 1b) 精确 + 稀疏友好：只按支撑集发门的受控 Ry（保真度=1，
            #     门数 ≈ O(支撑数·n) 而非 2^n）。UCCSD 优化态在 2^n 希尔伯特空间里
            #     只有 C(n_orb,n_alpha)·C(n_orb,n_beta) 个非零振幅，稀疏制备远小于
            #     均匀受控 Ry，适合 10~12 比特活性空间。
            if _rv is not None and n <= 12:
                try:
                    _c2 = _build_sparse_prep(_rv, n)
                    _t = _transpile(_c2, basis_gates=_basis, optimization_level=1, seed_transpiler=0)
                    _cand.append(("sparse-exact", _t, _fid_of(_t), len(_t.data)))
                except Exception:
                    pass

            # 2) 精确：qiskit initialize 多优化级别（复振幅态或实态兜底）
            for _lvl in (3, 2, 1, 0):
                try:
                    _qc0 = _QC(n)
                    _qc0.initialize(psi_full, list(range(n)))
                    _t = _transpile(_qc0, basis_gates=_basis, optimization_level=_lvl, seed_transpiler=0)
                    _cand.append(("init-opt%d" % _lvl, _t, _fid_of(_t), len(_t.data)))
                except Exception:
                    pass

            # 3) 近似：按保真度目标截断到前 k 个主导行列式，用稀疏制备换取更少门
            if _rv is not None and n <= 12:
                try:
                    _pr = _rv.astype(float) ** 2
                    _tot = float(_pr.sum())
                    if _tot > 0:
                        _pr = _pr / _tot
                        _order = np.argsort(-_pr)
                        _cum = np.cumsum(_pr[_order])
                        _kmin = int(np.searchsorted(_cum, _fid_target - 1e-12) + 1)
                        _kmin = max(1, min(_kmin, int(_order.size)))
                        _nnz = int(np.sum(_pr > 1e-12))
                        if _kmin < _nnz:  # 确实发生了截断
                            _wt = np.zeros_like(_rv)
                            _wt[_order[:_kmin]] = _rv[_order[:_kmin]]
                            _c1 = _build_sparse_prep(_wt, n)
                            _t = _transpile(_c1, basis_gates=_basis, optimization_level=3, seed_transpiler=0)
                            _cand.append(("sparse-top%d" % _kmin, _t, _fid_of(_t), len(_t.data)))
                except Exception:
                    pass

            if not _cand:
                raise ValueError("no synthesis strategy produced a circuit")

            _exact = [c for c in _cand if c[2] >= 0.999999]
            _meet = [c for c in _cand if c[2] >= _fid_target - 1e-9]
            _best_exact = min(_exact, key=lambda c: c[3]) if _exact else None
            # 候选指标表（供前端/审计对比：两比特门才是噪声主因）
            _cand_energy = {id(_tq): _energy_of(_tq) for _tg, _tq, _fd, _ng in _cand}
            circuit_metrics = sorted(
                ({"tag": _tg, "gates": int(_ng), "two_qubit": int(_n2q(_tq)),
                  "depth": int(_tq.depth()), "fidelity": round(float(_fd), 9),
                  "energy_hartree": (None if _cand_energy.get(id(_tq)) is None
                                     else round(_cand_energy[id(_tq)], 9)),
                  "delta_energy_hartree": (None if _cand_energy.get(id(_tq)) is None
                                           else round(_cand_energy[id(_tq)] - vqe_energy, 9))}
                 for _tg, _tq, _fd, _ng in _cand),
                key=lambda d: (d["two_qubit"], d["gates"], d["depth"]))
            # 抗噪版线路：在**保真度 ≥ 0.999999（精确）**的候选里取两比特门最少者；
            # 若只有 ≥0.99 的近似候选，则在 _meet 里同样按两比特门最少取。
            _min_pool = _exact or _meet
            _min_cand = (min(_min_pool, key=lambda c: (_n2q(c[1]), c[3], c[1].depth()))
                         if _min_pool else None)
            # 高压缩抗噪线路（lean）：**硬约束=态保真度 ≥ fid_target（默认 0.99）**，
            # 在此前提下同时最小化「两比特门（噪声主因）→ 能量偏差 → 总门数 → 深度」。
            # 不再把能量偏差当硬门槛，否则一旦没有「既 ≥0.99 又 ≤1mHa」的候选就退化成
            # 不抗噪的拟设本体；改为把它放进排序键（同门数下优先能量更准的那条），
            # 保证「只要存在保真度达标候选，就一定能给出最抗噪线路」。
            # 抗噪版线路必须**真比 min 更抗噪**：两比特门更少**且**深度不明显变差
            # （≤1.1×min）。否则宁可让 lean=min——避免出现「两比特只少几个、却多几十门/
            # 更深」的伪优化（LiH 曾出现 lean 751 门 > min 717 门）。
            _lean_pool = _meet or []
            def _lean_key(c):
                _dE = _cand_energy.get(id(c[1]))
                _dE = abs(float(_dE) - vqe_energy) if _dE is not None else float("inf")
                return (_n2q(c[1]), c[1].depth(), round(_dE, 6), c[3])
            if _min_cand is not None:
                _min2q = _n2q(_min_cand[1])
                _mind = _min_cand[1].depth()
                _better = [c for c in _lean_pool
                           if _n2q(c[1]) < _min2q and c[1].depth() <= _mind * 1.10]
            else:
                _better = list(_lean_pool)
            _lean_cand = (min(_better, key=_lean_key) if _better
                          else (_min_cand if _min_cand is not None else None))
            # 优先用「UCCSD 拟设本体」：它就是被变分优化的那条线路（θ 为优化值），
            # 只要保真度达标就选它，不再用「把收敛态压成态制备线路」的替代品。
            _ansatz_cand = next((c for c in _cand if c[0] == "uccsd-ansatz"
                                 and c[2] >= 0.999999), None)
            if _ansatz_cand is not None:
                _tag, tqc, _fid, _ng = _ansatz_cand
            elif _meet:
                _best_meet = min(_meet, key=lambda c: c[3])
                # 只有当近似线路比精确线路至少小 20% 时才采用近似，否则保留精确
                if _best_exact is not None and _best_meet[3] >= 0.8 * _best_exact[3]:
                    _tag, tqc, _fid, _ng = _best_exact
                else:
                    _tag, tqc, _fid, _ng = _best_meet
            elif _best_exact is not None:
                _tag, tqc, _fid, _ng = _best_exact
            else:
                _fbest = max(c[2] for c in _cand)
                raise ValueError(
                    "state-prep synthesis fidelity %.6f below target %.6f across %d strategies; "
                    "circuit omitted (VQE energy & curves remain valid)"
                    % (_fbest, _fid_target, len(_cand)))
            def _to_ops(_qc) -> list[dict]:
                """把转译后的 qiskit 线路摊平成平台前端可渲染的门序列。"""
                _out: list[dict] = []
                for instr in _qc.data:
                    name = instr.operation.name
                    qidx = [_qc.find_bit(qb).index for qb in instr.qubits]
                    if name == "x":
                        _out.append({"gate": "X", "targets": [qidx[0]]})
                    elif name == "h":
                        _out.append({"gate": "H", "targets": [qidx[0]]})
                    elif name == "rx":
                        _out.append({"gate": "RX", "targets": [qidx[0]], "theta": float(instr.operation.params[0])})
                    elif name == "ry":
                        _out.append({"gate": "RY", "targets": [qidx[0]], "theta": float(instr.operation.params[0])})
                    elif name == "rz":
                        _out.append({"gate": "RZ", "targets": [qidx[0]], "theta": float(instr.operation.params[0])})
                    elif name == "cx":
                        _out.append({"gate": "CX", "controls": [qidx[0]], "targets": [qidx[1]]})
                    elif name == "reset":
                        continue  # 初态即 |0…0>，reset 为无操作
                    else:  # 未预期门：放弃导出（不影响能量结果）
                        raise ValueError(f"unsupported gate {name}")
                _out.append({"gate": "MEASURE", "targets": list(range(n))})
                return _out

            ops = _to_ops(tqc)
            circuit = {"qubits": n, "operations": ops}

            # ---- 抗噪版（最小等价）线路：保真度 ≥ target，两比特门最少 ----
            circuit_lean = None
            circuit_lean_note = None
            if _min_cand is not None:
                _mtag, _mqc, _mfid, _mng = _min_cand
                circuit_min = {"qubits": n, "operations": _to_ops(_mqc)}
                # 该线路实际制备的态矢量（与 psi_full 同序，已由保真度校验对齐）：
                # 供有限 shots 采样**直接以它为基态**，从而得到这条线路自己的实测能量。
                try:
                    circuit_min_state_vector = [
                        [float(z.real), float(z.imag)] for z in _SV(_mqc).data]
                except Exception:  # noqa: BLE001
                    circuit_min_state_vector = None
                _m2q = _n2q(_mqc)
                _a2q = _n2q(tqc)
                if _mtag == _tag and len(ops) == len(circuit_min["operations"]):
                    circuit_min_note = (
                        f"最小等价线路 = 当前主线路（{_mtag}）：{len(circuit_min['operations'])} 个门 / "
                        f"{_m2q} 个两比特门，保真度 {_mfid:.6f} —— 已无可再减的两比特门")
                else:
                    circuit_min_note = (
                        f"抗噪最小等价线路（{_mtag}，保真度 {_mfid:.6f}）："
                        f"{len(circuit_min['operations'])} 个门 / {_m2q} 个两比特门，"
                        f"深度 {_mqc.depth()}；主线路为 {_tag}：{len(ops)} 个门 / {_a2q} 个两比特门、"
                        f"深度 {tqc.depth()}。真机噪声主要来自两比特门，"
                        f"两比特门 {_a2q}→{_m2q} 约等于把退相干损失按比例削减")
            # lean 始终导出（只要存在保真度 ≥ target 的候选）：即使它与 min 是同一
            # 条线路（该分子已到抗噪下限、无法再稀疏），也照样给出，备注说明原因——
            # 前端无需再“猜”为何缺 lean。
            if _lean_cand is not None:
                _ltag, _lqc, _lfid, _lng = _lean_cand
                circuit_lean = {"qubits": n, "operations": _to_ops(_lqc)}
                try:
                    circuit_lean_state_vector = [
                        [float(z.real), float(z.imag)] for z in _SV(_lqc).data]
                except Exception:  # noqa: BLE001
                    circuit_lean_state_vector = None
                _ldE = (_cand_energy.get(id(_lqc)) or vqe_energy) - vqe_energy
                _same_as_min = (_min_cand is not None and _lean_cand[1] is _min_cand[1])
                if _same_as_min:
                    circuit_lean_note = (
                        f"高压缩抗噪线路 = 最小等价线路（{_ltag}）：{len(circuit_lean['operations'])} 个门 / "
                        f"{_n2q(_lqc)} 个两比特门，深度 {_lqc.depth()}；态保真度 {_lfid:.6f}"
                        f"（≥{_fid_target:.2f}）。该分子基态不是单一主导行列式，截断后两比特门不会更少，"
                        f"这条精确最小等价线路已是抗噪下限（再压会牺牲保真度/化学精度）。")
                else:
                    circuit_lean_note = (
                        f"高压缩抗噪线路（{_ltag}）：{len(circuit_lean['operations'])} 个门 / "
                        f"{_n2q(_lqc)} 个两比特门，深度 {_lqc.depth()}；"
                        f"态保真度 {_lfid:.6f}（≥{_fid_target:.2f}），能量偏差 {_ldE * 1000:+.3f} mHa；"
                        f"两比特门 {_n2q(tqc)}→{_n2q(_lqc)}（真机噪声主要来自两比特门）")
            _kind = "精确" if _fid >= 0.999999 else "近似(保真度目标%.3f)" % _fid_target
            if _tag == "uccsd-ansatz":
                circuit_kind = "uccsd-ansatz"
                circuit_note = (
                    f"UCCSD 变分拟设本体导出 {len(ops)} 个门（HF 参考态 + "
                    f"{len(gmeta)} 个 exp(θ_k·G_k)，θ 为变分优化值；保真度 {_fid:.6f}；"
                    "x/h/rx/ry/rz/cx + 测量）")
            else:
                circuit_kind = "state-prep"
                circuit_note = (
                    f"收敛态编译为态制备线路 {len(ops)} 个门（{_tag}·{_kind}，"
                    f"保真度 {_fid:.6f}；非 UCCSD 参数化拟设，仅等价制备同一收敛态）")
        except Exception as exc:  # qiskit 缺失或保真度不足：保留能量/曲线，线路省略
            circuit = None
            circuit_kind = "none"
            circuit_note = f"circuit export unavailable: {type(exc).__name__}: {exc}"
        # 供有限 shots 采样直接演化的、真实归一化优化态矢量（线路不可用时仍可采样）
        state_vector = [[float(z.real), float(z.imag)] for z in psi_full]

    prepared = {
        "ok": True,
        "hamiltonian": {"h1": h1.tolist(), "ecore": ecore, "eri": eri.tolist()},
        "sector": {"n_orb": n_orb, "n_alpha": n_alpha, "n_beta": n_beta},
        "hf_occupation": occ,
        "measurement": {"bit_order": "reversed", "n_qubits": n},
        "pauli_terms": pauli_terms,
        "state_vector": state_vector,
    }

    return {
        "ok": True,
        "circuit": circuit,
        "circuit_kind": circuit_kind,
        "circuit_note": circuit_note,
        "circuit_min": circuit_min,
        "circuit_min_note": circuit_min_note,
        "circuit_min_gates": (len(circuit_min["operations"])
                              if circuit_min else None),
        "circuit_lean": circuit_lean,
        "circuit_lean_note": circuit_lean_note,
        "circuit_lean_gates": (len(circuit_lean["operations"])
                               if circuit_lean else None),
        "circuit_min_state_vector": circuit_min_state_vector,
        "circuit_lean_state_vector": circuit_lean_state_vector,
        "circuit_metrics": circuit_metrics,
        "ansatz_parameters": [
            {"name": _g[0], "theta": float(_th)}
            for _g, _th in zip(generators, params_list)
        ],
        "prepared": prepared,
        "molecule": atoms,
        "basis": basis,
        "charge": charge,
        "spin": spin,
        "active": {"n_elec": n_alpha + n_beta, "n_orb": n_orb},
        "ansatz": "uccsd",
        "n_qubits": n,
        "n_determinants": dim,
        "n_params": len(generators),
        "n_pauli_terms": len(pauli_terms),
        "pauli_note": pauli_note,
        "generators": [g[0] for g in generators],
        "hf_energy": hf_energy,
        "vqe_energy": vqe_energy,
        "fci_energy": fci_energy,
        "correlation_recovered": (
            None if abs(hf_energy - fci_energy) < 1e-12
            else (hf_energy - vqe_energy) / (hf_energy - fci_energy)
        ),
        "params": params_list,
        "iterations": nfev,
        "converged": converged,
        "energy_history": curve,
        "method_note": (
            "UCCSD 拟设（singles+doubles）在活性空间上做 BFGS 变分优化，"
            "能量为 <ψ(θ)|H|ψ(θ)>（经典态矢量精确期望）；FCI 为同活性空间"
            "精确对角化参考。"
        ),
    }


def _fit_power_law(points: list[tuple[float, float]]) -> dict | None:
    """对 (size, cost) 做 log–log 直线拟合 cost = a·size^b，返回 b/a/R²。"""
    import math

    pts = [(x, y) for x, y in points if x and x > 0 and y and y > 0]
    if len(pts) < 2:
        return None
    xs = [math.log(x) for x, _ in pts]
    ys = [math.log(y) for _, y in pts]
    n = len(pts)
    mx = sum(xs) / n
    my = sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    sxy = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    if sxx == 0:
        return None
    b = sxy / sxx
    a = my - b * mx
    ss_tot = sum((y - my) ** 2 for y in ys)
    ss_res = sum((y - (a + b * x)) ** 2 for x, y in zip(xs, ys))
    r2 = 1.0 - ss_res / ss_tot if ss_tot > 0 else 1.0
    return {"exponent": b, "prefactor": math.exp(a), "r2": r2, "n_points": n}


def measurement_plan(request: dict) -> dict:
    """返回哈密顿量的 **qubit-wise 对易（QWC）测量分组**，供真机分组采样。

    真机只能做计算基测量：要测 ``<P>``（P 为 Pauli 串）必须先把每个非恒等
    比特转到对应基（X→H；Y→RZ(-π/2)·H；Z/I→无门）。QWC 的一组 Pauli 项每比特
    上的非恒等算符一致，可**共用一次基变换和同一批比特串**，于是真机任务数从
    ``O(项数)`` 降到 ``O(组数)``。

    请求字段与 ``vqe`` 的活性空间口径一致：
    ``molecule / basis / charge / spin / active_n_orb / active_n_elec``。

    返回::

        {"ok": True, "n_qubits": n, "n_terms": T, "n_groups": G,
         "hf_mask": int, "energy_reference": None,
         "groups": [{"sig": int, "paulis": ["I","Z",...],
                     "abs_coeff_sum": float,
                     "terms": [[coeff, ["Z","I",...]], ...]}, ...]}

    分组顺序：**纯对角组（无 X/Y，sig 只含 I/Z）排最前**（它的比特串即计算基
    计数，可直接给 HF 态占比 / top 行列式），其余按 Σ|c_P| 降序 —— 真机按组
    计费/排队，用户先拿到影响最大的项。
    """
    import itertools

    import numpy as np

    from chemflow.impls.pyscf_impls import (
        active_from_scf,
        build_molecule,
    )
    from chemflow.runtime.artifacts import ArtifactStore
    from chemflow.types import ElectronicModel

    atoms = _normalize_atoms(str(request.get("molecule") or ""))
    if not atoms:
        return _fail("molecule is required")
    basis = str(request.get("basis") or "sto-3g")
    charge = int(request.get("charge") or 0)
    spin = int(request.get("spin") or 0)
    store = ArtifactStore()
    data = build_molecule(atoms, ElectronicModel(basis=basis), store, charge=charge, spin=spin)
    a_orb = request.get("active_n_orb")
    a_elec = request.get("active_n_elec")
    if a_orb:
        if a_elec is None:
            return _fail("active_n_elec is required when active_n_orb is set")
        data = active_from_scf(data, int(a_elec), int(a_orb), store)

    sector = data.sector
    n_orb, n_alpha, n_beta = sector.n_orb, sector.n_alpha, sector.n_beta
    if n_orb < 1 or (n_alpha + n_beta) < 1:
        return _fail("empty active space")
    n = 2 * n_orb
    if n > 16:
        return _fail(f"{n} qubits exceeds the 16-qubit measurement-plan limit")
    h1 = np.array(store.get(data.hamiltonian.h1_ref), dtype=float)
    eri = np.array(store.get(data.hamiltonian.h2_ref), dtype=float)
    ecore = float(data.hamiltonian.ledger.total().value)

    def spin_of(i: int) -> int:
        return i // n_orb

    def h1so(p: int, q: int) -> float:
        return float(h1[p % n_orb, q % n_orb]) if spin_of(p) == spin_of(q) else 0.0

    def eriso(p: int, q: int, r: int, s: int) -> float:
        if spin_of(p) == spin_of(q) and spin_of(r) == spin_of(s):
            return float(eri[p % n_orb, q % n_orb, r % n_orb, s % n_orb])
        return 0.0

    h1_terms = [(p, q, c) for p in range(n) for q in range(n)
                if (c := h1so(p, q)) != 0.0]
    eri_terms = [(p, q, rr, ss, c)
                 for p in range(n) for q in range(n)
                 for rr in range(n) for ss in range(n)
                 if (c := eriso(p, q, rr, ss)) != 0.0]
    terms, _note = _pauli_from_integrals(
        h1, eri, ecore, n_orb, n_alpha, n_beta, h1_terms, eri_terms)

    # --- 贪心 QWC 分组（每比特 2 bit 签名：0=I 1=X 2=Y 3=Z）---
    _VAL = {"I": 0, "X": 1, "Y": 2, "Z": 3}
    groups: list[dict] = []
    for coeff, paulis in terms:
        sig = 0
        for q, ch in enumerate(paulis):
            sig |= _VAL.get(ch, 0) << (2 * q)
        placed = False
        for grp in groups:
            g = grp["sig"]
            compatible = True
            for q in range(n):
                a = (sig >> (2 * q)) & 3
                b = (g >> (2 * q)) & 3
                if a and b and a != b:
                    compatible = False
                    break
            if compatible:
                grp["sig"] = g | sig
                grp["terms"].append([float(coeff), list(paulis)])
                placed = True
                break
        if not placed:
            groups.append({"sig": sig, "terms": [[float(coeff), list(paulis)]]})

    out = []
    for grp in groups:
        sig = int(grp["sig"])
        paulis = ["I"] * n
        for q in range(n):
            val = (sig >> (2 * q)) & 3
            paulis[q] = {0: "I", 1: "X", 2: "Y", 3: "Z"}[val]
        out.append({
            "sig": sig,
            "paulis": paulis,
            "abs_coeff_sum": float(sum(abs(t[0]) for t in grp["terms"])),
            "terms": grp["terms"],
        })
    # 纯对角组（无 X/Y）排最前：它的比特串就是计算基计数。
    out.sort(key=lambda g: (0 if all(p in ("I", "Z") for p in g["paulis"]) else 1,
                            -g["abs_coeff_sum"]))

    hf_mask = 0
    for i in range(n_alpha):
        hf_mask |= 1 << i
    for i in range(n_beta):
        hf_mask |= 1 << (n_orb + i)
    return {
        "ok": True,
        "n_qubits": n,
        "n_terms": len(terms),
        "n_groups": len(out),
        "hf_mask": int(hf_mask),
        "groups": out,
        "note": ("真机按组提交：每组一次 job；纯对角组（无 X/Y）在最前，"
                 "其 counts 即计算基分布。非对角项按 QWC 分组共用基变换。"),
    }


def cost_scan(request: dict) -> dict:
    """按 ≥3 个活性空间尺寸实测 UCCSD-VQE 成本，拟合规模–成本幂律。

    先探测该分子 STO-3G 实际可支持的活性轨道数上限（不同分子不同），再选最多 3 个
    可行尺寸（优先 2/3/4，不足则补 1），每个尺寸跑一次 light 版 vqe（跳过门电路导出/
    Pauli 分解）记录墙钟/CPU 时间与问题规模，得到 cost ≈ a·(n_determinants)^b。真实计时。
    """
    from chemflow.impls.pyscf_impls import active_from_scf, build_molecule
    from chemflow.runtime.artifacts import ArtifactStore
    from chemflow.types import ElectronicModel

    molecule = request.get("molecule")
    if not molecule:
        return _fail("molecule is required")
    atoms = _normalize_atoms(str(molecule))
    basis = str(request.get("basis") or "sto-3g")
    charge = int(request.get("charge") or 0)
    spin = int(request.get("spin") or 0)
    active_elec = int(request.get("active_n_elec") or 2)

    # 探测可行活性轨道数（便宜：仅建分子+活性空间变换，不做 VQE）。
    store = ArtifactStore()
    try:
        data = build_molecule(atoms, ElectronicModel(basis=basis), store,
                              charge=charge, spin=spin)
    except Exception as exc:  # noqa: BLE001
        return _fail(f"build failed: {type(exc).__name__}: {exc}")
    # 尺寸上限 6 个活性轨道（12 比特）：Pauli 分解/态矢量按 2^n 增长，
    # n_orb=7（14 比特）会到 4.3GB 内存量级，超出可执行范围。
    valid: list[int] = []
    for k in range(1, 7):
        # 逐尺寸探测：不能一遇到不可行就 break —— 当 n_elec 较大时，
        # 小的 n_orb（如 1、2、3）装不下电子会失败，但更大的尺寸反而可行。
        try:
            active_from_scf(data, active_elec, k, store)
        except Exception:  # noqa: BLE001
            continue
        valid.append(k)
    elec_note = None
    nonzero = [k for k in valid if k >= 2]
    if len(nonzero) < 3 and active_elec > 2:
        # 主活性空间电子数较大时，可行的 non-degenerate 尺寸可能不足 3 个
        # （如 8e 至少要 4 个轨道）。此时用 2e 探针扫 n_orb 以获得 ≥3 个规模点，
        # 并在 note 中如实说明探针口径 —— 成本标度只关心规模–耗时关系。
        probe_elec = 2
        probe_valid: list[int] = []
        for k in range(1, 7):
            try:
                active_from_scf(data, probe_elec, k, store)
            except Exception:  # noqa: BLE001
                continue
            probe_valid.append(k)
        probe_nonzero = [k for k in probe_valid if k >= 2]
        if len(probe_nonzero) > len(nonzero):
            elec_note = (f"主活性空间 n_elec={active_elec} 仅 {nonzero} 个可行尺寸（不足 3 个），"
                         f"成本曲线改用 n_elec={probe_elec} 探针扫描 n_orb；"
                         "仅用于测量规模–耗时标度，不代表主活性空间的电子数。")
            active_elec = probe_elec
            valid = probe_valid
            nonzero = probe_nonzero
    # 只在 n_orb>=2 的尺寸里选点：n_orb=1 的活性空间只有一个行列式
    # （n_determinants=1，log 维度=0），是退化点，会把 log–log 拟合拉偏，
    # 必须排除而不是"凑满 3 个"；不足 3 个就如实报告，不虚构。
    # 允许多点扫描：默认取至多 6 个（n_orb=2..7）可行尺寸，形成真正的成本曲线
    # （不同分子总轨道数不同，小分子可能不足 6 点，则取其上限，如实报告）。
    max_sizes = max(1, min(6, int(request.get("max_sizes") or 6)))
    chosen = [k for k in (2, 3, 4, 5, 6) if k in nonzero][:max_sizes]
    if not chosen:
        return _fail("no feasible non-degenerate active-space size for cost scan")

    repeats = max(1, min(7, int(request.get("repeats") or 3)))
    points: list[dict] = []
    for n_orb in chosen:
        req = {"molecule": atoms, "basis": basis, "charge": charge, "spin": spin,
               "active_n_orb": int(n_orb), "active_n_elec": active_elec, "light": True}
        wall = cpu = float("inf")
        r = None
        for _ in range(repeats):  # 重复取最小值，降低计时抖动
            c0 = time.process_time()
            t0 = time.perf_counter()
            try:
                r = vqe(req)
            except Exception as exc:  # noqa: BLE001
                r = _fail(f"{type(exc).__name__}: {exc}")
            wall = min(wall, time.perf_counter() - t0)
            cpu = min(cpu, time.process_time() - c0)
            if not r.get("ok"):
                break
        if not r.get("ok"):
            points.append({"n_orb": int(n_orb), "error": r.get("error"),
                           "wall_s": wall, "cpu_s": cpu})
            continue
        points.append({
            "n_orb": int(n_orb), "n_qubits": r.get("n_qubits"),
            "n_determinants": r.get("n_determinants"), "n_params": r.get("n_params"),
            "n_pauli_terms": r.get("n_pauli_terms"),
            "iterations": r.get("iterations"), "vqe_energy": r.get("vqe_energy"),
            "wall_s": wall, "cpu_s": cpu,
        })
    fit_points = [
        (p["n_determinants"], p["wall_s"]) for p in points
        if isinstance(p.get("n_determinants"), int) and p["n_determinants"] > 1
        and isinstance(p.get("wall_s"), (int, float)) and p["wall_s"] > 0
    ]
    # log–log 幂律至少需要 3 个不同规模点。少于 3 个时不给"拟合"，
    # 避免两点连线凑出 r²=1 的假精确（与 chemflow 核心 costs.py 同口径）。
    fit = _fit_power_law(fit_points) if len({x for x, _ in fit_points}) >= 3 else None
    total_orb = int(getattr(data.sector, "n_orb", 0))
    failed = [p["n_orb"] for p in points if "error" in p]
    note = None
    if len(chosen) < 3:
        note = (f"该分子 {basis.upper()} 仅支持 {chosen} 个非退化活性空间尺寸"
                f"（n_orb>=2，最多 {total_orb} 个活性轨道），不足 3 个，无法给出可信幂律；"
                f"可尝试更大基组（如 6-31g）以获得 3 个可用尺寸。")
    elif failed:
        note = f"尺寸 {failed} 计算失败，未纳入拟合。"
    if elec_note:
        note = (note + " " if note else "") + elec_note
    return {
        "ok": True, "molecule": atoms, "basis": basis,
        "active_n_elec": active_elec,
        "total_orbitals": total_orb, "sizes": [int(x) for x in chosen],
        "excluded_degenerate": [int(k) for k in valid if k < 2],
        "points": points, "fit": fit, "note": note,
        "model": "cost ≈ a · (n_determinants)^b（log–log 最小二乘）",
    }



# ---------------------------------------------------------------------------
# 分子几何解析（name/SMILES → pyscf 坐标；供任意分子触发流水线）
# ---------------------------------------------------------------------------
def _valid_smiles(text: str):
    from rdkit import Chem
    mol = Chem.MolFromSmiles(text)
    return mol


def _embed_smiles(smiles: str):
    """SMILES → 3D 坐标（RDKit ETKDG + MMFF 优化），返回 (atoms, formula, charge, n_atoms)。"""
    from rdkit import Chem
    from rdkit.Chem import AllChem, rdMolDescriptors

    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        return None
    mol = Chem.AddHs(mol)
    params = AllChem.ETKDGv3()
    params.randomSeed = 0xF00D
    if AllChem.EmbedMolecule(mol, params) != 0:
        if AllChem.EmbedMolecule(mol, useRandomCoords=True) != 0:
            return None
    try:
        if AllChem.MMFFHasAllMoleculeParams(mol):
            AllChem.MMFFOptimizeMolecule(mol, maxIters=500)
        else:
            AllChem.UFFOptimizeMolecule(mol, maxIters=500)
    except Exception:
        pass
    conf = mol.GetConformer()
    lines = []
    for atom in mol.GetAtoms():
        pos = conf.GetAtomPosition(atom.GetIdx())
        lines.append(f"{atom.GetSymbol()} {pos.x:.6f} {pos.y:.6f} {pos.z:.6f}")
    formula = rdMolDescriptors.CalcMolFormula(mol)
    charge = Chem.GetFormalCharge(mol)
    return "; ".join(lines), formula, int(charge), mol.GetNumAtoms()


def geometry(request: dict) -> dict:
    """把用户给的分子名/中文别名/SMILES/坐标解析为可计算的 pyscf 几何。

    解析顺序：显式 atoms → 内置精确几何 → 名字/别名查 SMILES → 名字本身当 SMILES。
    返回 {ok, atoms, name, formula, charge, n_atoms, source}。全部基于真实结构，
    绝不编造；无法解析时返回结构化失败并提示改用 smiles 或坐标。
    """
    atoms = request.get("atoms")
    if isinstance(atoms, str) and atoms.strip():
        return {"ok": True, "atoms": _normalize_atoms(atoms), "name": request.get("name") or "custom",
                "formula": None, "charge": int(request.get("charge") or 0),
                "n_atoms": None, "source": "user-provided coordinates"}

    import os
    import sys as _sys
    _sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from molecule_db import lookup  # noqa: E402

    name = str(request.get("name") or "").strip()
    smiles = str(request.get("smiles") or "").strip()
    charge = int(request.get("charge") or 0)
    canonical = ""
    source = "user SMILES"

    if not smiles and name:
        canonical, db_smiles, curated = lookup(name)
        if curated:
            return {"ok": True, "atoms": _normalize_atoms(curated),
                    "name": canonical or name, "formula": None, "charge": charge,
                    "n_atoms": None, "source": "curated geometry (equilibrium)"}
        if db_smiles:
            smiles = db_smiles
            source = f"SMILES ({canonical}) → RDKit ETKDG"
        elif _valid_smiles(name) is not None:
            smiles = name
            canonical = name
            source = "user SMILES → RDKit ETKDG"
        else:
            return _fail(
                f"无法识别分子 {name!r}：不在内置名单且不是有效 SMILES/坐标。"
                "请改用 smiles 参数（如 'CCO' 表示乙醇）或直接给 pyscf 坐标。"
            )

    if not smiles:
        return _fail("geometry requires one of atoms / name / smiles")

    embedded = _embed_smiles(smiles)
    if embedded is None:
        return _fail(f"SMILES 解析/嵌入失败：{smiles!r}")
    coords, formula, formal_charge, n_atoms = embedded
    return {
        "ok": True, "atoms": coords, "name": canonical or smiles,
        "formula": formula, "charge": (charge if charge else formal_charge),
        "n_atoms": n_atoms, "source": source,
    }


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print(json.dumps(_fail("usage: skill_driver.py <prepare|analyze|scan|simulate|vqe|cost_scan|plan|geometry>")))
        return 2
    command = argv[1]
    try:
        request = json.load(sys.stdin)
    except json.JSONDecodeError as exc:
        print(json.dumps(_fail(f"invalid JSON request: {exc}")))
        return 2
    try:
        if command == "prepare":
            result = prepare(request)
        elif command == "analyze":
            result = analyze(request)
        elif command == "scan":
            result = scan(request)
        elif command == "simulate":
            result = simulate(request)
        elif command == "vqe":
            result = vqe(request)
        elif command == "cost_scan":
            result = cost_scan(request)
        elif command == "plan":
            result = measurement_plan(request)
        elif command == "geometry":
            result = geometry(request)
        else:
            result = _fail(f"unknown command {command!r}")
    except Exception as exc:  # 结构化失败，便于后端记录轨迹
        result = _fail(f"{type(exc).__name__}: {exc}")
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result.get("ok") else 1


# ---------------------------------------------------------------------------
# 本地模拟采样（仅用于离线验证轨迹管线；真机采样由后端适配器提交）
# ---------------------------------------------------------------------------
def simulate(request: dict) -> dict:
    from qiskit import QuantumCircuit
    from qiskit_aer import AerSimulator

    circuit = request.get("circuit") or {}
    shots = int(request.get("shots") or 1024)
    qubits = int(circuit.get("qubits") or 0)
    operations = circuit.get("operations") or []
    if qubits < 1 or not operations:
        return _fail("circuit with qubits and operations is required")
    qc = QuantumCircuit(qubits, qubits)
    measured = 0
    for op in operations:
        gate = str(op.get("gate", "")).upper()
        targets = op.get("targets") or []
        if gate == "X":
            qc.x(targets[0])
        elif gate == "H":
            qc.h(targets[0])
        elif gate == "MEASURE":
            qc.measure(list(targets), list(range(measured, measured + len(targets))))
            measured += len(targets)
        else:
            return _fail(f"simulate does not support gate {gate!r}")
    counts = AerSimulator(seed_simulator=int(request.get("seed") or 0)).run(
        qc, shots=shots
    ).result().get_counts()
    return {"ok": True, "counts": {str(k): int(v) for k, v in counts.items()},
            "shots": shots, "source": "aer_simulator"}


if __name__ == "__main__":
    sys.exit(main(sys.argv))
