"""比较苯、萘、蒽的前线轨道能量和 HOMO–LUMO 能隙。
在结果中切换 HOMO、LUMO 和能隙。轨道能隙不能直接当作光学激发能或体材料带隙。
气相中性单重态，CPU RHF/STO-3G 单点计算，仅用于教学。坐标单位为 Å。
"""
import os
os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
import argparse
import json
import math
import qcl

HARTREE_TO_EV = 27.211386245988


@qcl.workflow
def single_point(molecule, cpu):
    """计算总能量、最高占据轨道和最低未占据轨道的能量。"""
    mf = qcl.scf.rhf(molecule).to(cpu)
    return mf.energy, mf.homo, mf.lumo


def xyz_text(atom_string: str, label: str) -> str:
    """Convert Cartesian QCL geometry to standard XYZ with a count/comment line."""
    lines = [line.strip() for line in atom_string.splitlines() if line.strip()]
    return str(len(lines)) + "\n" + label + "\n" + "\n".join(lines) + "\n"


def emit(title: str, x_label: str, y_label: str, points: list) -> None:
    """Refuse non-finite plot values; preserve structures alongside every result."""
    if not points or any(not math.isfinite(p[key]) for p in points for key in ("x", "y")):
        raise ValueError("Empty or non-finite result series")
    print('QAP_SERIES ' + json.dumps({"title": title, "xLabel": x_label,
          "yLabel": y_label, "points": points}, allow_nan=False))


def evaluate(cases: list, timeout_s: float) -> list:
    """Serial, bounded CPU SCF. Failure propagates; no fake or partial series."""
    cpu = qcl.Cluster.local().cpus[0]
    rows = []
    for x, label, molecule, atom_string in cases:
        plan = single_point.compile(molecule, cpu)
        result = plan.run(timeout_s=timeout_s)
        energy, homo, lumo = [float(item.value) for item in result]
        if not all(math.isfinite(v) for v in (energy, homo, lumo)):
            raise ValueError("Non-finite SCF result: " + label)
        print(f"{label}: E={energy:.12f} Ha; HOMO={homo:.9f} Ha; LUMO={lumo:.9f} Ha")
        xyz = xyz_text(atom_string, label)
        rows.append({"x": x, "label": label, "energy": energy,
                     "homo": homo, "lumo": lumo, "xyz": xyz})
    return rows

# Benzene, naphthalene, anthracene; vertical RHF orbital comparison, not an optical excitation.
# OpenChemLib 9.26.0，种子 20261125，显式氢，初始构象用 MMFF94s+ 优化。
# 未计入溶剂、热、色散及零点校正。定量研究需验证方法和基组的收敛性。
ATOMS_0 = """C 1.2913576 0.1078683 0.9306349
C 2.6601685 0.0942802 1.1984230
C 3.4792441 -0.8604732 0.5958447
C 2.9295086 -1.8016385 -0.2745220
C 1.5606973 -1.7880505 -0.5423103
C 0.7416217 -0.8332971 0.0602681
H 0.6532033 0.8517310 1.4001128
H 3.0884763 0.8275561 1.8765389
H 4.5457057 -0.8710599 0.8044825
H 3.5676628 -2.5455012 -0.7439999
H 1.1323901 -2.5213266 -1.2204261
H -0.3248398 -0.8227105 -0.1483699"""
mol_0 = qcl.Molecule(ATOMS_0, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_1 = """C 1.3245255 1.6131250 -1.9235354
C 0.8590598 2.1378441 -0.7213888
C 1.0135254 1.4140728 0.4621721
C 1.6361451 0.1552205 0.4578012
C 1.7995213 -0.5859406 1.6394832
C 2.4206909 -1.8358190 1.6177140
C 2.8861568 -2.3605384 0.4155677
C 2.7316912 -1.6367672 -0.7679934
C 2.1090715 -0.3779146 -0.7636229
C 1.9456951 0.3632467 -1.9453049
H 1.2048225 2.1757052 -2.8456491
H 0.3752829 3.1108538 -0.7032013
H 0.6433835 1.8405252 1.3916524
H 1.4423536 -0.1925019 2.5883972
H 2.5403939 -2.3983990 2.5398277
H 3.3699335 -3.3335482 0.3973807
H 3.1018332 -2.0632199 -1.6974735
H 2.3028627 -0.0301918 -2.8942189"""
mol_1 = qcl.Molecule(ATOMS_1, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_2 = """C -1.6898903 1.6104875 -0.8628147
C -1.6440898 0.9429868 0.3570939
C -0.4142411 0.6856269 0.9647737
C 0.7861672 1.0930175 0.3594082
C 2.0314504 0.8411189 0.9588952
C 3.2314864 1.2488396 0.3528876
C 4.4770969 0.9973180 0.9517262
C 5.6610842 1.4084960 0.3376054
C 5.6153067 2.0759982 -0.8823032
C 4.3854680 2.3333711 -1.4900055
C 3.1850398 1.9259925 -0.8846641
C 1.9397510 2.1778924 -1.4841540
C 0.7397098 1.7701700 -0.8781438
C -0.5059169 2.0216782 -1.4769599
H -2.6463867 1.8119783 -1.3378550
H -2.5647241 0.6218687 0.8371610
H -0.3989836 0.1625859 1.9183344
H 2.0672674 0.3189856 1.9131341
H 4.5334228 0.4768938 1.9051776
H 6.6175707 1.2069953 0.8126626
H 6.5359535 2.3971077 -1.3623532
H 4.3702344 2.8564134 -2.4435659
H 1.9039340 2.7000264 -2.4383943
H -0.5622687 2.5421005 -2.4304109"""
mol_2 = qcl.Molecule(ATOMS_2, basis="sto-3g", charge=0, spin=0, unit="angstrom")

CASES = [
    (1, "benzene", mol_0, ATOMS_0),
    (2, "naphthalene", mol_1, ATOMS_1),
    (3, "anthracene", mol_2, ATOMS_2),
]

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--timeout-s", type=float, default=600.0, help="Per-geometry wall time limit")
    args = parser.parse_args()
    if not math.isfinite(args.timeout_s) or args.timeout_s <= 0:
        parser.error("--timeout-s must be finite and positive")
    rows = evaluate(CASES, args.timeout_s)
    # Orbital energies, not an optical excitation or a bulk band gap.
    for key, title in (("homo", "HOMO"), ("lumo", "LUMO"), ("gap", "HOMO-LUMO gap")):
        points = []
        for row in rows:
            value = row["lumo"] - row["homo"] if key == "gap" else row[key]
            xyz = row["xyz"]
            points.append({"x": row["x"], "y": value * HARTREE_TO_EV,
                           "label": row["label"], "xyz": xyz})
        emit("苯 / 萘 / 蒽：前线轨道与能隙 / " + title, "稠合苯环数", "eV", points)
