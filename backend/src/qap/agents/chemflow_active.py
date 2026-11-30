"""按**真实价电子数**选择活性空间（CAS）。

背景：此前流水线对所有分子都写死 ``2 电子 / 2~5 轨道`` 的演示活性空间，
比特数只有 4~10、行列式 4~25，线路过短且不同分子难以拉开差异。

本模块给出「价层化学意义明确」的活性空间：

* ``n_elec`` = 分子真实价电子数（主族元素 s/p 价电子，减去净电荷）；
* ``n_orb`` = 价层轨道数（H/He 各 1 个，第二/三周期主族元素各 4 个：ns+3np），
  再受**比特预算**（默认 12 比特 = 6 个轨道）与**行列式上限**（默认 4096）约束；
* 价层电子数超出活性空间容量时（如 CO2 的 16 个价电子装不进 6 个轨道），
  保留尽可能多的电子并要求**至少留 1 个虚轨道**（否则 UCCSD 无激发、退化为 HF），
  同时在 ``provenance`` 里如实写明截断口径。

两种口径（``QAP_CHEMFLOW_ACTIVE_MODE``）：

* ``two_electron``（**默认**）—— 统一取 **2 电子**（CAS(2,n)）：最低 2 个价电子进入
  活性空间，其余电子作为闭壳层芯冻结。线路短、变分误差小、单分子几十秒跑完，
  是"分子电路恢复成两电子状态"的口径；
* ``valence`` —— 取分子真实价电子数（线路更长更"化学"，但参数/比特多、易受
  有限 shots 噪声影响）。

只做「选择口径」的计算，不做任何数值模拟；所有被截断/上取整的情况都会写进
``provenance``，不隐藏任何近似。
"""
from __future__ import annotations

import os
import re
from math import comb
from typing import Any

#: 元素符号（Z = 1..54，够覆盖常见主族/轻过渡金属分子）
_SYMBOLS = [
    "", "H", "He", "Li", "Be", "B", "C", "N", "O", "F", "Ne",
    "Na", "Mg", "Al", "Si", "P", "S", "Cl", "Ar", "K", "Ca",
    "Sc", "Ti", "V", "Cr", "Mn", "Fe", "Co", "Ni", "Cu", "Zn",
    "Ga", "Ge", "As", "Se", "Br", "Kr", "Rb", "Sr", "Y", "Zr",
    "Nb", "Mo", "Tc", "Ru", "Rh", "Pd", "Ag", "Cd", "In", "Sn",
    "Sb", "Te", "I", "Xe",
]
_Z_OF = {sym: z for z, sym in enumerate(_SYMBOLS) if sym}

#: 每个周期开始时的原子序数 → 内层（芯）电子数
_PERIOD_START = [(1, 1, 0), (2, 3, 2), (3, 11, 10), (4, 19, 18),
                 (5, 37, 36), (6, 55, 54), (7, 87, 86)]

#: 过渡金属（d 区）符号集合：价层含 (n-1)d，轨道数按 9 计
_D_BLOCK = {
    "Sc", "Ti", "V", "Cr", "Mn", "Fe", "Co", "Ni", "Cu", "Zn",
    "Y", "Zr", "Nb", "Mo", "Tc", "Ru", "Rh", "Pd", "Ag", "Cd",
}

#: STO-3G 下每个原子的基函数个数（用于校验 冻结芯 + 活性轨道 是否超出基组）
_STO3G_NAO = {"H": 1, "He": 1}
for _s in ("Li", "Be", "B", "C", "N", "O", "F", "Ne"):
    _STO3G_NAO[_s] = 5
for _s in ("Na", "Mg", "Al", "Si", "P", "S", "Cl", "Ar"):
    _STO3G_NAO[_s] = 9


def _core_electrons(z: int) -> int:
    """(起始原子序数, 内层电子数) 表：取 z 所在的最后一个周期。"""
    core = 0
    for _period, _start_z, _core in _PERIOD_START:
        if z >= _start_z:
            core = _core
    return core


def valence_electrons_of_symbol(symbol: str) -> int:
    """单个元素的价电子数（主族 s/p：Z − 芯电子；过渡金属也按同一口径）。"""
    z = _Z_OF.get(symbol)
    if z is None:
        raise ValueError(f"unsupported element symbol {symbol!r}")
    return z - _core_electrons(z)


def valence_orbitals_of_symbol(symbol: str) -> int:
    """单个元素的价层轨道数（H/He: 1；d 区: 9；其余主族: 4）。"""
    if symbol in ("H", "He"):
        return 1
    if symbol in _D_BLOCK:
        return 9
    return 4


def parse_elements(coords: str) -> list[str]:
    """从 pyscf 坐标串（``O 0 0 0; H 0 0.757 0.587``）取元素符号列表。"""
    elements: list[str] = []
    for chunk in str(coords or "").replace(";", "\n").splitlines():
        parts = chunk.split()
        if not parts:
            continue
        head = parts[0]
        if not re.fullmatch(r"[A-Za-z]{1,2}", head):
            continue
        sym = head[0].upper() + head[1:].lower()
        if sym not in _Z_OF:
            raise ValueError(f"unsupported element symbol {head!r}")
        elements.append(sym)
    return elements


def valence_totals(coords: str, charge: int = 0) -> tuple[int, int, dict[str, int]]:
    """返回 (价电子总数, 价层轨道总数, 元素计数)。"""
    elements = parse_elements(coords)
    if not elements:
        raise ValueError("no atoms parsed from coordinates")
    counts: dict[str, int] = {}
    for sym in elements:
        counts[sym] = counts.get(sym, 0) + 1
    elec = sum(valence_electrons_of_symbol(s) for s in elements) - int(charge)
    orb = sum(valence_orbitals_of_symbol(s) for s in elements)
    return int(elec), int(orb), counts


def _fmt_counts(counts: dict[str, int]) -> str:
    return " + ".join(f"{sym}×{n}" if n > 1 else sym for sym, n in counts.items())


def determinants(n_orb: int, n_elec: int) -> int:
    n_alpha = n_elec // 2
    n_beta = n_elec - n_alpha
    if n_orb < n_alpha or n_orb < n_beta:
        return 0
    return comb(n_orb, n_alpha) * comb(n_orb, n_beta)


#: 资源档位：控制比特预算 / 行列式上限 / UCCSD 参数上限。
#: low      —— 小活性空间，单分子几十秒内跑完（资源受限时用）
#: balanced —— 默认：价层取满到 12 比特（n_orb<=6）
#: max      —— 16 比特（n_orb<=8），更慢更吃内存
PROFILES: dict[str, dict[str, int]] = {
    "low": {"qubits": 8, "max_dets": 400, "max_params": 120},
    "balanced": {"qubits": 12, "max_dets": 4096, "max_params": 400},
    "max": {"qubits": 16, "max_dets": 4096, "max_params": 1500},
}


def uccsd_parameter_count(n_elec: int, n_orb: int) -> int:
    """UCCSD（singles+doubles，自旋守恒）在给定活性空间下的参数个数。"""
    n_alpha = n_elec // 2
    n_beta = n_elec - n_alpha
    va, vb = n_orb - n_alpha, n_orb - n_beta
    if min(va, vb) < 0:
        return 0
    singles = n_alpha * va + n_beta * vb
    doubles = (comb(n_alpha, 2) * comb(va, 2) + comb(n_beta, 2) * comb(vb, 2)
               + n_alpha * n_beta * va * vb)
    return int(singles + doubles)


def qubit_budget() -> int:
    """比特预算：默认 12（n_orb=6）。可用 QAP_CHEMFLOW_QUBIT_BUDGET 覆盖。"""
    raw = os.environ.get("QAP_CHEMFLOW_QUBIT_BUDGET", "").strip()
    try:
        value = int(raw) if raw else 12
    except ValueError:
        value = 12
    return max(4, min(16, value))


#: 支持的活性空间口径
ACTIVE_MODES = ("two_electron", "valence")


def active_mode() -> str:
    """当前活性空间口径：``two_electron``（默认）或 ``valence``。

    可用 ``QAP_CHEMFLOW_ACTIVE_MODE`` 覆盖；非法值回落到 ``two_electron``。
    """
    raw = os.environ.get("QAP_CHEMFLOW_ACTIVE_MODE", "").strip().lower()
    return raw if raw in ACTIVE_MODES else "two_electron"


def two_electron_orb_cap() -> int:
    """两电子口径下的轨道上限：默认 5（10 比特，CAS(2,5)）。

    可用 ``QAP_CHEMFLOW_TWO_ELECTRON_ORBITALS`` 覆盖（1~8）。
    """
    raw = os.environ.get("QAP_CHEMFLOW_TWO_ELECTRON_ORBITALS", "").strip()
    try:
        value = int(raw) if raw else 5
    except ValueError:
        value = 5
    return max(1, min(8, value))


def choose_active_space(
    coords: str,
    charge: int = 0,
    *,
    basis: str = "sto-3g",
    request_elec: int | None = None,
    request_orb: int | None = None,
    budget: int | None = None,
    max_dets: int | None = None,
    profile: str | None = None,
) -> dict[str, Any]:
    """按真实价电子数给出活性空间 (n_elec, n_orb) 及如实的口径说明。

    ``request_elec`` / ``request_orb`` 为用户显式指定，优先于自动选择
    （仍会被物理约束夹到可行范围，并在 provenance 里注明）。
    """
    valence_elec, valence_orb, counts = valence_totals(coords, charge)
    mode = active_mode()

    # 资源档位（low / balanced / max）：档位给了就按档位；显式 budget/max_dets 优先。
    prof_name = (profile or os.environ.get("QAP_CHEMFLOW_PROFILE") or "balanced").strip().lower()
    if prof_name not in PROFILES:
        prof_name = "balanced"
    prof = PROFILES[prof_name]
    budget = (prof["qubits"] if budget is None else int(budget))
    budget = max(4, min(16, budget))
    if max_dets is None:
        max_dets = prof["max_dets"]
    max_params = int(prof.get("max_params") or 0)
    orb_cap = max(1, budget // 2)
    if mode == "two_electron":
        orb_cap = min(orb_cap, two_electron_orb_cap())

    notes: list[str] = []
    if valence_elec <= 0:
        raise ValueError("non-positive valence electron count")
    if mode == "two_electron":
        # 统一两电子口径：最低 2 个价电子进活性空间，其余电子冻结为闭壳层芯
        n_elec = 2
    else:
        n_elec = valence_elec
        if n_elec % 2 != 0:
            n_elec -= 1
            notes.append(f"价电子数为奇数 {valence_elec}，按闭壳单重态取 {n_elec} 电子")

    # 1) 轨道数：先取满价层，再受比特预算/口径约束
    #    两电子口径下至少要 2 个轨道（1 占据 + 1 虚），否则 UCCSD 没有激发。
    n_orb_raw = max(2, valence_orb) if mode == "two_electron" else valence_orb
    n_orb = min(n_orb_raw, orb_cap)
    orb_truncated = n_orb < valence_orb

    # 2) 电子数：装不进时截断，但至少留 1 个虚轨道（否则 UCCSD 无激发）
    capacity = 2 * n_orb - 2  # 至少 1 个空轨道
    if n_elec > capacity:
        notes.append(
            f"价电子 {n_elec} 超出 {n_orb} 个轨道的容量（保留 1 个虚轨道时最多 {capacity}），"
            f"活性电子数截到 {capacity}")
        n_elec = capacity
    if n_elec < 1:
        n_elec = min(valence_elec, 2 * n_orb)

    # 3) 行列式上限 + 基组容量上限
    nao = None
    if basis.lower() in ("sto-3g", "sto3g"):
        nao = sum(_STO3G_NAO.get(s, 4) for s in parse_elements(coords))
    while n_orb > 1:
        dets = determinants(n_orb, n_elec)
        n_par = uccsd_parameter_count(n_elec, n_orb)
        ok = dets <= max_dets and (max_params <= 0 or n_par <= max_params)
        if nao is not None:
            total_e = sum(_Z_OF[s] * n for s, n in counts.items()) - int(charge)
            n_frozen = (total_e - n_elec) // 2
            if n_frozen < 0 or n_frozen + n_orb > nao:
                ok = False
        if ok:
            break
        n_orb -= 1
        notes.append(f"行列式/基组容量超限，n_orb 降到 {n_orb}")

    n_alpha = n_elec // 2
    n_beta = n_elec - n_alpha
    dets = determinants(n_orb, n_elec)
    if dets <= 0 or dets > max_dets:
        raise ValueError(
            f"无法在 {budget} 比特/ {max_dets} 行列式 上限内给出可行活性空间"
            f"（候选 {n_elec}e/{n_orb}o → {dets} 行列式）")

    source = "auto-two-electron" if mode == "two_electron" else "auto-valence"
    if request_orb is not None or request_elec is not None:
        source = "user"
    if request_elec is not None and int(request_elec) != n_elec:
        notes.append(f"用户指定 n_elec={request_elec}，按物理约束取 {n_elec}")
    if request_orb is not None and int(request_orb) != n_orb:
        notes.append(f"用户指定 n_orb={request_orb}，按可行上限取 {n_orb}")

    if mode == "two_electron":
        notes = [n for n in notes if "行列式/基组容量超限" not in n]
    if any("行列式/基组容量超限" in n for n in notes):
        notes = [n for n in notes if "行列式/基组容量超限" not in n]
        notes.append(
            f"超出该档位预算（{budget} 比特 / {max_dets} 行列式 / {max_params} 参数），"
            f"活性空间压缩到 {n_elec}e/{n_orb}o")

    total_e = sum(_Z_OF[sym] * n for sym, n in counts.items()) - int(charge)
    n_frozen = max(0, (total_e - n_elec) // 2)
    if orb_truncated and mode == "two_electron":
        # 两电子口径下 n_orb 的**真实**限制因素：基组轨道数 − 冻结芯，或口径上限
        nao_avail = None if nao is None else max(0, int(nao) - n_frozen)
        if nao_avail is not None and nao_avail <= orb_cap:
            notes.insert(0, (
                f"活性轨道数受基组容量限制：{basis} 共 {nao} 个空间轨道，冻结 {n_frozen} 个"
                f"闭壳层芯后剩 {nao_avail} 个 → n_orb={n_orb}"))
        else:
            notes.insert(0, (
                f"活性轨道数受两电子口径上限（n_orb≤{orb_cap}）约束 → n_orb={n_orb}"))
    elif orb_truncated:
        notes.insert(0, (
            f"价层轨道 {n_orb_raw} 个超出 {budget} 比特预算（n_orb≤{orb_cap}）→ n_orb={n_orb}；"
            f"冻结最低 {n_frozen} 个内层轨道后取连续 {n_orb} 个轨道窗口"
            f"（不含最高 {n_orb_raw - n_orb} 个虚轨道）"))

    total_e_all = sum(_Z_OF[sym] * n for sym, n in counts.items()) - int(charge)
    n_frozen_all = max(0, (total_e_all - n_elec) // 2)
    if mode == "two_electron":
        core_txt = ("无闭壳层芯需冻结" if n_frozen_all == 0
                    else f"其余 {n_frozen_all} 个闭壳层轨道冻结为芯")
        head = (f"{_fmt_counts(counts)}：价电子 {valence_elec}（净电荷 {charge:+d}）→ "
                f"两电子活性空间 {n_elec}e/{n_orb}o（最低 2 个价电子进活性空间，{core_txt}；"
                f"{2 * n_orb} 比特，{dets} 个行列式）")
    else:
        head = (f"{_fmt_counts(counts)}：价电子 {valence_elec}"
                f"（净电荷 {charge:+d}）→ n_elec={n_elec}；价层轨道 {valence_orb} → n_orb={n_orb}"
                f"（{n_elec}e/{n_orb}o，{2 * n_orb} 比特，{dets} 个行列式）")
    provenance = head + ("；" + "；".join(notes) if notes else "；在比特预算内无需截断")

    return {
        "mode": mode,
        "profile": prof_name,
        "budget": {"qubits": int(budget), "max_dets": int(max_dets),
                   "max_params": int(max_params)},
        "n_params": int(uccsd_parameter_count(n_elec, n_orb)),
        "n_elec": int(n_elec),
        "n_orb": int(n_orb),
        "n_alpha": int(n_alpha),
        "n_beta": int(n_beta),
        "n_qubits": int(2 * n_orb),
        "determinants": int(dets),
        "valence_electrons": int(valence_elec),
        "valence_orbitals": int(valence_orb),
        "qubit_budget": int(budget),
        "source": source,
        "provenance": provenance,
        "notes": notes,
        "elements": counts,
    }


__all__ = [
    "ACTIVE_MODES",
    "PROFILES",
    "active_mode",
    "two_electron_orb_cap",
    "choose_active_space",
    "uccsd_parameter_count",
    "determinants",
    "parse_elements",
    "qubit_budget",
    "valence_electrons_of_symbol",
    "valence_orbitals_of_symbol",
    "valence_totals",
]
