"""以噻吩四聚体模拟聚噻吩有限链段，比较三个候选构象的相对能量。
只比较给定构象，不代表全局最稳定构象。以本组最低能量为零点。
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

# Three rigid candidates from one MMFF94s+ geometry; zero-based dihedral atoms 6,7,8,9, targets 60/180/300 degrees. Not an exhaustive conformer search or free energies. H-capped finite molecule; no periodic polymer or bulk prediction.
# OpenChemLib 9.26.0，种子 20261125，显式氢，初始构象用 MMFF94s+ 优化。
# 未计入溶剂、热、色散及零点校正。定量研究需验证方法和基组的收敛性。
ATOMS_0 = """C 4.0809441 6.0433993 -4.7346727
C 4.1744761 4.8742610 -5.4509980
C 3.2165228 3.9089844 -5.0201693
C 2.4128549 4.3613992 -3.9850910
C 1.3428252 3.6549868 -3.3054835
C 0.5422879 4.1061141 -2.2723949
C -0.4152132 3.1376742 -1.8444294
C -0.3397720 1.9530677 -2.5534806
C -1.1484760 0.7589931 -2.3935432
C -2.5191043 0.6313624 -2.5232560
C -2.9796630 -0.7003115 -2.2944306
C -1.9579222 -1.5811422 -1.9914006
C -2.0532268 -3.0000335 -1.7024262
C -1.0295158 -3.8826179 -1.3941991
C -1.4856777 -5.2149420 -1.1664502
C -2.8488373 -5.3202327 -1.3059634
S -3.5662763 -3.8248390 -1.7074549
S -0.4507405 -0.7581943 -1.9930161
S 0.9052461 2.0502437 -3.7322947
S 2.8489762 5.9723935 -3.5559742
H 4.6774007 6.9385215 -4.8459564
H 4.8931297 4.7151771 -6.2455892
H 3.1313209 2.9235189 -5.4619501
H 0.6260952 5.0905575 -1.8279498
H -1.1237233 3.3210224 -1.0456941
H -3.1824932 1.4507879 -2.7723277
H -4.0238584 -0.9827726 -2.3540476
H 0.0134112 -3.5964971 -1.3308894
H -0.8437590 -6.0498988 -0.9136022
H -3.4605580 -6.2045837 -1.1914742"""
mol_0 = qcl.Molecule(ATOMS_0, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_1 = """C 4.0809441 6.0433993 -4.7346727
C 4.1744761 4.8742610 -5.4509980
C 3.2165228 3.9089844 -5.0201693
C 2.4128549 4.3613992 -3.9850910
C 1.3428252 3.6549868 -3.3054835
C 0.5422879 4.1061141 -2.2723949
C -0.4152132 3.1376742 -1.8444294
C -0.3397720 1.9530677 -2.5534806
C -1.1484760 0.7589931 -2.3935432
C -1.0730298 -0.4256107 -3.1025980
C -2.0305636 -1.3940338 -2.6746766
C -2.8311599 -0.9428826 -1.6416459
C -3.9012200 -1.6492909 -0.9620871
C -4.7071053 -1.1956994 0.0707474
C -5.6643076 -2.1613862 0.5023180
C -5.5679910 -3.3320121 -0.2112032
S -4.3343677 -3.2618792 -1.3882211
S -2.3935656 0.6618476 -1.2148027
S 0.9052461 2.0502437 -3.7322947
S 2.8489762 5.9723935 -3.5559742
H 4.6774007 6.9385215 -4.8459564
H 4.8931297 4.7151771 -6.2455892
H 3.1313209 2.9235189 -5.4619501
H 0.6260952 5.0905575 -1.8279498
H -1.1237233 3.3210224 -1.0456941
H -0.3644480 -0.6089858 -3.9012624
H -2.1143896 -2.3784661 -3.1191410
H -4.6240396 -0.2090930 0.5103812
H -6.3844004 -2.0015343 1.2954500
H -6.1633055 -4.2277502 -0.0987729"""
mol_1 = qcl.Molecule(ATOMS_1, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_2 = """C 4.0809441 6.0433993 -4.7346727
C 4.1744761 4.8742610 -5.4509980
C 3.2165228 3.9089844 -5.0201693
C 2.4128549 4.3613992 -3.9850910
C 1.3428252 3.6549868 -3.3054835
C 0.5422879 4.1061141 -2.2723949
C -0.4152132 3.1376742 -1.8444294
C -0.3397720 1.9530677 -2.5534806
C -1.1484760 0.7589931 -2.3935432
C -1.2822842 -0.0387173 -1.2721644
C -2.1678977 -1.1401079 -1.4733073
C -2.7047317 -1.1765529 -2.7469341
C -3.6337885 -2.1437265 -3.3012536
C -4.1688386 -2.1831244 -4.5795778
C -5.0557792 -3.2815790 -4.7839661
C -5.1784211 -4.0572766 -3.6561335
S -4.2315730 -3.4625941 -2.3669678
S -2.1123256 0.1419908 -3.6739402
S 0.9052461 2.0502437 -3.7322947
S 2.8489762 5.9723935 -3.5559742
H 4.6774007 6.9385215 -4.8459564
H 4.8931297 4.7151771 -6.2455892
H 3.1313209 2.9235189 -5.4619501
H 0.6260952 5.0905575 -1.8279498
H -1.1237233 3.3210224 -1.0456941
H -0.7722778 0.1450001 -0.3342300
H -2.3906260 -1.8676349 -0.7020882
H -3.9409085 -1.4567459 -5.3502866
H -5.5748790 -3.4883661 -5.7118234
H -5.7793844 -4.9467488 -3.5254851"""
mol_2 = qcl.Molecule(ATOMS_2, basis="sto-3g", charge=0, spin=0, unit="angstrom")

CASES = [
    (1, "聚噻吩有限链段（四聚体 C16H10S4） conformer 1 (60 deg)", mol_0, ATOMS_0),
    (2, "聚噻吩有限链段（四聚体 C16H10S4） conformer 2 (180 deg)", mol_1, ATOMS_1),
    (3, "聚噻吩有限链段（四聚体 C16H10S4） conformer 3 (300 deg)", mol_2, ATOMS_2),
]

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--timeout-s", type=float, default=600.0, help="Per-geometry wall time limit")
    args = parser.parse_args()
    if not math.isfinite(args.timeout_s) or args.timeout_s <= 0:
        parser.error("--timeout-s must be finite and positive")
    rows = evaluate(CASES, args.timeout_s)
    # Relative only within this fixed-composition family; minimum among sampled candidates.
    reference = min(row["energy"] for row in rows)
    points = []
    for row in rows:
        xyz = row["xyz"]
        points.append({"x": row["x"], "y": (row["energy"] - reference) * HARTREE_TO_EV,
                       "label": row["label"], "xyz": xyz})
    emit("聚噻吩有限链段（四聚体 C16H10S4）：候选构象相对能量", "构象序号", "相对能量 (eV)", points)
