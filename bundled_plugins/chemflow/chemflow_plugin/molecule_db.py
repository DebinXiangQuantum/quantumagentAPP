"""分子名/中文别名 → SMILES 数据库（供 skill_driver 的 geometry 命令用）。

目的（用户诉求）：让 chemflow 子 Agent 对**任意常见分子**都能真实跑轨迹，
不再只限于后端内置的 23 个预置坐标。解析顺序见 skill_driver.geometry：
显式坐标 → 内置精确几何 → 本表/别名的 SMILES（RDKit 生成 3D）→ 用户直给的 SMILES。

RDKit 生成的几何是 ETKDG 嵌入（非 DFT 优化），仅用于建立可计算的初始结构；
报告里会如实标注几何来源。
"""

from __future__ import annotations

#: 规范名 → SMILES（RDKit 可解析；含部分离子/自由基的显式电荷/未成对电子）
NAME_TO_SMILES: dict[str, str] = {
    # --- 双原子 / 小分子 ---
    "h2": "[H][H]", "n2": "N#N", "o2": "O=O", "f2": "FF",
    "cl2": "ClCl", "br2": "BrBr", "i2": "II",
    "hf": "[H]F", "hcl": "[H]Cl", "hbr": "[H]Br", "hi": "[H]I",
    "co": "[C-]#[O+]", "no": "[N]=O",
    # --- 氢化物 ---
    "ch4": "C", "nh3": "N", "h2o": "O", "h2s": "S", "h2se": "[SeH2]",
    "h2te": "[TeH2]", "ph3": "P", "ash3": "[AsH3]", "sih4": "[SiH4]",
    "geh4": "[GeH4]", "h2o2": "OO", "h2co": "C=O", "hcn": "C#N",
    # --- 常见有机物 ---
    "c2h6": "CC", "c2h4": "C=C", "c2h2": "C#C",
    "c3h8": "CCC", "c3h6": "CC=C", "c3h4": "CC#C",
    "c4h10": "CCCC", "isobutane": "CC(C)C", "cyclopropane": "C1CC1",
    "cyclohexane": "C1CCCCC1", "benzene": "c1ccccc1", "c6h6": "c1ccccc1",
    "toluene": "Cc1ccccc1", "phenol": "Oc1ccccc1", "aniline": "Nc1ccccc1",
    "pyridine": "c1ccncc1", "pyrrole": "c1cc[nH]c1", "furan": "c1ccoc1",
    "thiophene": "c1ccsc1", "naphthalene": "c1ccc2ccccc2c1",
    "methanol": "CO", "ethanol": "CCO", "propanol": "CCCO",
    "formaldehyde": "C=O", "acetaldehyde": "CC=O", "acetone": "CC(C)=O",
    "formic_acid": "O=CO", "acetic_acid": "CC(=O)O",
    "dimethyl_ether": "COC", "ethyl_acetate": "CCOC(C)=O",
    "dimethylsulfoxide": "CS(C)=O", "dmso": "CS(C)=O",
    "dimethylformamide": "CN(C)C=O", "dmf": "CN(C)C=O",
    "acetonitrile": "CC#N", "tetrahydrofuran": "C1CCOC1", "thf": "C1CCOC1",
    "urea": "NC(=O)N", "glycine": "NCC(=O)O", "alanine": "C[C@@H](N)C(=O)O",
    "glucose": "OC[C@H]1OC(O)[C@H](O)[C@@H](O)[C@@H]1O",
    "caffeine": "Cn1cnc2c1c(=O)n(C)c(=O)n2C",
    "nitromethane": "C[N+](=O)[O-]", "hydrazine": "NN", "hydroxylamine": "NO",
    # --- 无机 / 卤化物 ---
    "co2": "O=C=O", "n2o": "N#[N+][O-]", "no2": "O=[N]=O",
    "so2": "O=S=O", "so3": "O=S(=O)=O", "o3": "[O-][O+]=O",
    "cs2": "S=C=S", "pcl3": "ClP(Cl)Cl", "pcl5": "ClP(Cl)(Cl)(Cl)Cl",
    "bcl3": "ClB(Cl)Cl", "bf3": "FB(F)F", "sf6": "FS(F)(F)(F)(F)F",
    "sicl4": "Cl[Si](Cl)(Cl)Cl", "ccl4": "ClC(Cl)(Cl)Cl",
    "chcl3": "ClC(Cl)Cl", "ch2cl2": "ClCCl", "phosgene": "ClC(=O)Cl",
    "socl2": "O=S(Cl)Cl", "nitric_acid": "O[N+](=O)[O-]",
    "sulfuric_acid": "OS(=O)(=O)O", "phosphoric_acid": "OP(=O)(O)O",
    "boric_acid": "OB(O)O", "silane": "[SiH4]",
    # --- 离子（SMILES 中显式电荷） ---
    "oh-": "[OH-]", "cn-": "[C-]#N", "nh4+": "[NH4+]", "h3o+": "[OH3+]",
    "hco3-": "OC(=O)[O-]", "co3_2-": "O=C([O-])[O-]",
    "so4_2-": "[O-]S(=O)(=O)[O-]", "no3-": "O[N+](=O)[O-]",
    "n3-": "[N-]=[N+]=[N-]", "scn-": "S=C=N",
}

#: 中文名 / 常见写法 / 化学式写法 → 规范名（指向 NAME_TO_SMILES 的键）
ALIASES: dict[str, str] = {
    "水": "h2o", "双氧水": "h2o2", "过氧化氢": "h2o2", "氨": "nh3",
    "氨气": "nh3", "甲烷": "ch4", "氢气": "h2", "氢分子": "h2",
    "氮气": "n2", "氮分子": "n2", "氧气": "o2", "臭氧": "o3",
    "氟气": "f2", "氯气": "cl2", "溴": "br2", "碘": "i2",
    "氟化氢": "hf", "氯化氢": "hcl", "溴化氢": "hbr", "碘化氢": "hi",
    "硫化氢": "h2s", "磷化氢": "ph3", "砷化氢": "ash3", "硅烷": "sih4",
    "锗烷": "geh4", "甲硅烷": "sih4",
    "二氧化碳": "co2", "一氧化碳": "co", "一氧化氮": "no",
    "二氧化氮": "no2", "一氧化二氮": "n2o", "笑气": "n2o",
    "二氧化硫": "so2", "三氧化硫": "so3", "二硫化碳": "cs2",
    "氰化氢": "hcn", "甲醛": "formaldehyde", "乙醛": "acetaldehyde",
    "丙酮": "acetone", "甲酸": "formic_acid", "乙酸": "acetic_acid",
    "醋酸": "acetic_acid", "甲醇": "methanol", "乙醇": "ethanol",
    "酒精": "ethanol", "丙醇": "propanol", "乙醚": "dimethyl_ether",
    "二甲醚": "dimethyl_ether", "乙腈": "acetonitrile",
    "苯": "benzene", "甲苯": "toluene", "苯酚": "phenol", "苯胺": "aniline",
    "吡啶": "pyridine", "吡咯": "pyrrole", "呋喃": "furan",
    "噻吩": "thiophene", "萘": "naphthalene", "环己烷": "cyclohexane",
    "乙烷": "c2h6", "乙烯": "c2h4", "乙炔": "c2h2", "丙烷": "c3h8",
    "丙烯": "c3h6", "丁烷": "c4h10", "异丁烷": "isobutane",
    "葡萄糖": "glucose", "尿素": "urea", "甘氨酸": "glycine",
    "丙氨酸": "alanine", "咖啡因": "caffeine", "三氯甲烷": "chcl3",
    "氯仿": "chcl3", "四氯化碳": "ccl4", "光气": "phosgene",
    "三氯化磷": "pcl3", "五氯化磷": "pcl5", "三氯化硼": "bcl3",
    "三氟化硼": "bf3", "六氟化硫": "sf6", "四氯化硅": "sicl4",
    "亚硫酰氯": "socl2", "氯化亚砜": "socl2", "硝酸": "nitric_acid",
    "硫酸": "sulfuric_acid", "磷酸": "phosphoric_acid", "硼酸": "boric_acid",
    "二甲基亚砜": "dmso", "dmf": "dmf", "n,n-二甲基甲酰胺": "dmf",
    "四氢呋喃": "thf", "thf": "thf", "乙酸乙酯": "ethyl_acetate",
    "硝基甲烷": "nitromethane", "肼": "hydrazine", "联氨": "hydrazine",
    "羟胺": "hydroxylamine",
    # 离子
    "氢氧根": "oh-", "铵根": "nh4+", "铵离子": "nh4+", "水合氢离子": "h3o+",
    "氰根": "cn-", "碳酸氢根": "hco3-", "碳酸根": "co3_2-",
    "硫酸根": "so4_2-", "硝酸根": "no3-", "叠氮根": "n3-", "硫氰根": "scn-",
}

#: 金属/重元素等 RDKit 无法可靠嵌入的体系 → 直接内置精确几何（Å）。
#: 键 = 规范名；值 = pyscf 坐标串（分号或换行分隔皆可）。
GEOMETRY_OVERRIDES: dict[str, str] = {
    "lih": "Li 0 0 0; H 0 0 1.60",
    "lif": "Li 0 0 0; F 0 0 1.56",
    "beo": "Be 0 0 0; O 0 0 1.33",
    "beh2": "Be 0 0 0; H 0 0 1.33; H 0 0 -1.33",
    "bh3": "B 0 0 0; H 0 1.19 0; H 1.03 -0.595 0; H -1.03 -0.595 0",
    "li2": "Li 0 0 0; Li 0 0 2.67",
    "nah": "Na 0 0 0; H 0 0 1.89",
    "kh": "K 0 0 0; H 0 0 2.24",
    "mgh2": "Mg 0 0 0; H 0 0 1.70; H 0.95 0 -0.95",
    "h3p": "H 0 0 0; H 0 0 0.9; H 0 0.8 -0.4",
    "heh": "He 0 0 0; H 0 0 0.774",
}

#: 由外部（后端预置表）注入的额外别名/几何，避免两处维护漂移。


def normalize(key: str) -> str:
    """规范化名字：小写、去空格、把常见下角标数字转普通数字。"""
    text = key.strip().lower()
    text = text.replace(" ", "").replace("₂", "2").replace("₃", "3")
    text = text.replace("₄", "4").replace("₅", "5").replace("₆", "6")
    return text


def lookup(name_or_formula: str) -> tuple[str, str | None, str | None]:
    """返回 (canonical, smiles|None, curated_geometry|None)。未知则 canonical=''。"""
    raw = name_or_formula.strip()
    key = normalize(raw)
    canonical = ALIASES.get(raw.strip(), None) or ALIASES.get(key, None) or key
    if canonical in GEOMETRY_OVERRIDES:
        return canonical, NAME_TO_SMILES.get(canonical), GEOMETRY_OVERRIDES[canonical]
    if canonical in NAME_TO_SMILES:
        return canonical, NAME_TO_SMILES[canonical], None
    # 化学式写法如 C2H6 也尝试直查（本表键已是小写化学式）
    if key in NAME_TO_SMILES:
        return key, NAME_TO_SMILES[key], None
    return "", None, None


__all__ = ["NAME_TO_SMILES", "ALIASES", "GEOMETRY_OVERRIDES", "lookup", "normalize"]
