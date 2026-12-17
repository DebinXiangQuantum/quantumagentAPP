"""比较 1 至 4 个噻吩环的有限链段，观察前线轨道能隙随链长的变化。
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

# H-capped alpha-linked finite oligomers, n=1,2,3,4. Orbital gap is not a bulk band gap.
# OpenChemLib 9.26.0，种子 20261125，显式氢，初始构象用 MMFF94s+ 优化。
# 未计入溶剂、热、色散及零点校正。定量研究需验证方法和基组的收敛性。
ATOMS_0 = """C 1.1184266 -1.0943175 0.2629139
C 1.2298409 0.3261314 0.2940410
C 1.1457710 0.8228666 1.5763563
S 0.9336179 -0.4190568 2.7348967
C 0.9535946 -1.6272359 1.5226658
H 1.1571420 -1.6951758 -0.6373820
H 1.3647945 0.9522362 -0.5793678
H 1.1984241 1.8557336 1.8920754
H 0.8435656 -2.6684438 1.7929341"""
mol_0 = qcl.Molecule(ATOMS_0, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_1 = """C -5.2300497 -2.7954092 1.6026457
C -5.1360849 -3.6095336 0.4994004
C -3.7992117 -3.6855402 0.0074769
C -2.9019409 -2.9285881 0.7449060
C -1.4745995 -2.7719322 0.5339182
C -0.5773350 -2.0149613 1.2713356
C 0.7595415 -2.0909771 0.7794240
C 0.8535145 -2.9051222 -0.3238054
S -0.6578329 -3.5684224 -0.7576371
S -3.7186987 -2.1321217 2.0364820
H -6.1146493 -2.5567966 2.1769827
H -5.9819033 -4.1268836 0.0634925
H -3.5198679 -4.2771248 -0.8560051
H -0.8566862 -1.4233575 2.1348020
H 1.6053561 -1.5736173 1.2153279
H 1.7381186 -3.1437445 -0.8981314"""
mol_1 = qcl.Molecule(ATOMS_1, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_2 = """C 0.8116331 -2.8783603 -0.2781813
C 0.6918583 -2.0711455 0.8276266
C -0.6532625 -2.0117025 1.2989587
C -1.5308669 -2.7741010 0.5436290
C -2.9594483 -2.9468850 0.7311789
C -3.8341219 -3.7086070 -0.0214042
C -5.1790410 -3.6459920 0.4530083
C -5.3229078 -2.8368442 1.5648707
C -6.5335890 -2.5412079 2.3083248
C -6.6783787 -1.7292840 3.4226765
C -8.0211042 -1.6643058 3.9000690
C -8.8725986 -2.4287727 3.1389513
S -8.0560577 -3.2146345 1.8630938
S -3.8043814 -2.1679429 2.0072683
S -0.6856192 -3.5550972 -0.7390426
H 1.7075782 -3.1046594 -0.8398280
H 1.5254054 -1.5473677 1.2792674
H -0.9518012 -1.4275458 2.1610403
H -3.5383572 -4.2950283 -0.8829554
H -5.9963224 -4.1805706 -0.0159418
H -5.8592283 -1.1952671 3.8889035
H -8.3414817 -1.0855657 4.7577061
H -9.9373690 -2.5648370 3.2698193"""
mol_2 = qcl.Molecule(ATOMS_2, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_3 = """C 4.0809441 6.0433993 -4.7346727
C 4.1744761 4.8742610 -5.4509980
C 3.2165228 3.9089844 -5.0201693
C 2.4128549 4.3613992 -3.9850910
C 1.3428252 3.6549868 -3.3054835
C 0.5422879 4.1061141 -2.2723949
C -0.4152132 3.1376742 -1.8444294
C -0.3397720 1.9530677 -2.5534806
C -1.1484760 0.7589931 -2.3935432
C -1.0717410 -0.4263086 -3.1012921
C -2.0297177 -1.3944918 -2.6738195
C -2.8319381 -0.9424612 -1.6424346
C -3.9028670 -1.6483990 -0.9637560
C -4.7103765 -1.1939292 0.0674225
C -5.6680278 -2.1593725 0.4985420
C -5.5704185 -3.3306966 -0.2136563
S -4.3350609 -3.2615019 -1.3889096
S -2.3952970 0.6627852 -1.2165573
S 0.9052461 2.0502437 -3.7322947
S 2.8489762 5.9723935 -3.5559742
H 4.6774007 6.9385215 -4.8459564
H 4.8931297 4.7151771 -6.2455892
H 3.1313209 2.9235189 -5.4619501
H 0.6260952 5.0905575 -1.8279498
H -1.1237233 3.3210224 -1.0456941
H -0.3619365 -0.6103459 -3.8987175
H -2.1126877 -2.3793878 -3.1174167
H -4.6281601 -0.2068642 0.5061858
H -6.3893303 -1.9988663 1.2904416
H -6.1657218 -4.2264401 -0.1012091"""
mol_3 = qcl.Molecule(ATOMS_3, basis="sto-3g", charge=0, spin=0, unit="angstrom")

CASES = [
    (1, "alpha-linked thiophene n=1", mol_0, ATOMS_0),
    (2, "alpha-linked thiophene n=2", mol_1, ATOMS_1),
    (3, "alpha-linked thiophene n=3", mol_2, ATOMS_2),
    (4, "alpha-linked thiophene n=4", mol_3, ATOMS_3),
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
        emit("噻吩 n=1–4：前线轨道与能隙 / " + title, "噻吩环数 n", "eV", points)
