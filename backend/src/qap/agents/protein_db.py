"""常见蛋白质名 → PDB ID 映射 + RCSB PDB 下载与裁剪。

用于 ``show_molecule_structure``：用户随口提到「蛋白质 / 血红蛋白」等也要能给出
**真实**的蛋白质结构卡片（数据来自 RCSB PDB，绝不编造结构）。只做结构展示，不做计算。
"""

from __future__ import annotations

import re

import httpx

#: RCSB PDB 文件下载地址
RCSB_PDB_URL = "https://files.rcsb.org/download/{pdb_id}.pdb"
#: 下载超时（秒）
FETCH_TIMEOUT_S = 20.0
#: 最多保留的原子记录数（防止超大结构撑爆对话卡片 payload）
MAX_PDB_ATOMS = 6000

#: 常见蛋白别名（中文 / 英文）→ (4 位 PDB ID, 展示名)。全部是 RCSB 真实条目。
PROTEIN_ALIASES: dict[str, tuple[str, str]] = {
    # 泛型「蛋白质」给一个代表性小蛋白（泛素），并提示可换 PDB ID
    "蛋白质": ("1UBQ", "泛素"),
    "蛋白质分子": ("1UBQ", "泛素"),
    "protein": ("1UBQ", "泛素"),
    "泛素": ("1UBQ", "泛素"),
    "ubiquitin": ("1UBQ", "泛素"),
    "胰岛素": ("4INS", "胰岛素"),
    "insulin": ("4INS", "胰岛素"),
    "血红蛋白": ("1HHO", "血红蛋白"),
    "hemoglobin": ("1HHO", "血红蛋白"),
    "haemoglobin": ("1HHO", "血红蛋白"),
    "肌红蛋白": ("1MBN", "肌红蛋白"),
    "myoglobin": ("1MBN", "肌红蛋白"),
    "溶菌酶": ("1LYZ", "溶菌酶"),
    "lysozyme": ("1LYZ", "溶菌酶"),
    "绿色荧光蛋白": ("1GFL", "绿色荧光蛋白"),
    "gfp": ("1GFL", "绿色荧光蛋白"),
    "牛血清白蛋白": ("4F5S", "牛血清白蛋白"),
    "血清白蛋白": ("4F5S", "牛血清白蛋白"),
    "白蛋白": ("4F5S", "牛血清白蛋白"),
    "bsa": ("4F5S", "牛血清白蛋白"),
    "albumin": ("4F5S", "牛血清白蛋白"),
    "细胞色素c": ("1HRC", "细胞色素 c"),
    "cytochromec": ("1HRC", "细胞色素 c"),
    "抗体": ("1IGT", "免疫球蛋白（抗体）"),
    "免疫球蛋白": ("1IGT", "免疫球蛋白（抗体）"),
    "antibody": ("1IGT", "免疫球蛋白（抗体）"),
    "胶原蛋白": ("1BKV", "胶原蛋白"),
    "collagen": ("1BKV", "胶原蛋白"),
    "胰蛋白酶": ("1S0Q", "胰蛋白酶"),
    "trypsin": ("1S0Q", "胰蛋白酶"),
    "铁蛋白": ("1FHA", "铁蛋白"),
    "ferritin": ("1FHA", "铁蛋白"),
}

_PDB_ID_RE = re.compile(r"^(?:pdb[:\s_-]*)?([0-9][a-z0-9]{3})$", re.I)


def _norm(text: str) -> str:
    return re.sub(r"[\s\-_]+", "", (text or "").strip().lower())


_ALIAS_INDEX: dict[str, tuple[str, str]] = {
    _norm(alias): ref for alias, ref in PROTEIN_ALIASES.items()
}

#: 进程内下载缓存（PDB ID → 原始 PDB 文本）
_PDB_CACHE: dict[str, str] = {}


def lookup_protein(query: str) -> tuple[str, str] | None:
    """把蛋白名/别名/PDB ID 解析为 ``(pdb_id, 展示名)``；不是蛋白返回 ``None``。

    - 别名表（中英文，忽略大小写/空格/连字符）优先；
    - 形如 ``1UBQ`` / ``pdb:1ubq`` 的 4 位 PDB ID 直接认；
    - 其余（如 ``h2o``、``CCO``）返回 None，交给小分子解析路径。
    """
    q = (query or "").strip()
    if not q:
        return None
    hit = _ALIAS_INDEX.get(_norm(q))
    if hit is not None:
        return hit
    m = _PDB_ID_RE.match(q)
    if m is not None:
        return m.group(1).upper(), ""
    return None


async def fetch_pdb(pdb_id: str) -> str:
    """下载 RCSB PDB 文本（带进程内缓存）；失败抛 ``RuntimeError``。"""
    key = pdb_id.strip().upper()
    if key in _PDB_CACHE:
        return _PDB_CACHE[key]
    url = RCSB_PDB_URL.format(pdb_id=key)
    try:
        async with httpx.AsyncClient(timeout=FETCH_TIMEOUT_S, follow_redirects=True) as client:
            resp = await client.get(url)
    except httpx.HTTPError as exc:  # 网络失败 / 超时
        raise RuntimeError(f"下载 {key} 失败：{exc}") from exc
    if resp.status_code != 200:
        raise RuntimeError(f"RCSB 返回 HTTP {resp.status_code}（PDB ID {key} 可能不存在）")
    text = resp.text
    if "ATOM  " not in text and "HETATM" not in text:
        raise RuntimeError(f"RCSB 返回内容不含原子记录（PDB ID {key}）")
    _PDB_CACHE[key] = text
    return text


def prepare_pdb(text: str) -> tuple[str, dict]:
    """裁剪 PDB 文本（去掉水分子与冗长头部）并统计链 / 残基 / 原子数。

    返回 ``(trimmed_text, stats)``；``stats`` 含 atoms / residues / chains / title / truncated。
    """
    kept: list[str] = []
    atoms = 0
    truncated = False
    residues: set[tuple[str, str, str]] = set()
    chains: list[str] = []
    title_parts: list[str] = []

    for line in text.splitlines():
        rec = line[:6].strip().upper()
        if rec == "HEADER":
            kept.append(line.rstrip())
        elif rec == "TITLE":
            title_parts.append(line[10:].strip())
            kept.append(line.rstrip())
        elif rec in ("ATOM", "HETATM"):
            resname = line[17:20].strip().upper() if len(line) >= 20 else ""
            if rec == "HETATM" and resname in ("HOH", "WAT", "DOD"):
                continue  # 水分子不显示，避免撑爆卡片
            if atoms >= MAX_PDB_ATOMS:
                truncated = True
                continue
            atoms += 1
            if rec == "ATOM" and len(line) >= 26:
                chain = line[21:22].strip() or "-"
                resseq = line[22:26].strip()
                if chain not in chains:
                    chains.append(chain)
                residues.add((chain, resseq, resname))
            kept.append(line.rstrip())
        elif rec == "TER":
            kept.append(line.rstrip())
        elif rec == "END" and line.strip().upper() in ("END", "END   "):
            kept.append("END")

    title = " ".join(part for part in title_parts if part).strip()
    stats = {
        "atoms": atoms,
        "residues": len(residues),
        "chains": chains,
        "title": title,
        "truncated": truncated,
    }
    return "\n".join(kept) + "\n", stats


__all__ = [
    "PROTEIN_ALIASES",
    "MAX_PDB_ATOMS",
    "lookup_protein",
    "fetch_pdb",
    "prepare_pdb",
]
