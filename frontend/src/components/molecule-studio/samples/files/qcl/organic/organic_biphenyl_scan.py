"""旋转联苯的环间单键，比较五个二面角的相对能量。
刚性扫描，不对各角度做几何优化。以本组最低能量为零点。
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

# Rigid scan around the inter-ring C-C bond; zero-based dihedral atoms 2,3,4,5. Fixed other internal coordinates; NOT a relaxed torsion potential.
# OpenChemLib 9.26.0，种子 20261125，显式氢，初始构象用 MMFF94s+ 优化。
# 未计入溶剂、热、色散及零点校正。定量研究需验证方法和基组的收敛性。
ATOMS_0 = """C 4.3140636 3.4949972 -0.6390619
C 2.9904080 3.6095644 -0.2221548
C 2.1807050 2.4730853 -0.1435790
C 2.6792894 1.2030518 -0.4787728
C 1.8256870 0.0063051 -0.3950750
C 0.4874091 0.0990926 0.0224529
C -0.3237885 -1.0362770 0.1016396
C 0.1909115 -2.2856373 -0.2347882
C 1.5149078 -2.4003711 -0.6505644
C 2.3242703 -1.2637286 -0.7302712
C 4.0175682 1.1102660 -0.8962978
C 4.8284233 2.2458012 -0.9766159
H 4.9441001 4.3783032 -0.7008378
H 2.5861430 4.5822963 0.0451935
H 1.1525685 2.5829608 0.1955553
H 0.0622847 1.0674328 0.2788440
H -1.3575259 -0.9421156 0.4235616
H -0.4391262 -3.1689424 -0.1730155
H 1.9212660 -3.3741136 -0.9109734
H 3.3593321 -1.3769403 -1.0464669
H 4.4357690 0.1452625 -1.1756274
H 5.8600659 2.1526484 -1.3054765"""
mol_0 = qcl.Molecule(ATOMS_0, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_1 = """C 4.3140636 3.4949972 -0.6390619
C 2.9904080 3.6095644 -0.2221548
C 2.1807050 2.4730853 -0.1435790
C 2.6792894 1.2030518 -0.4787728
C 1.8256870 0.0063051 -0.3950750
C 0.5127108 0.0168823 -0.8949833
C -0.2980920 -1.1188188 -0.8165091
C 0.1909161 -2.2856407 -0.2347886
C 1.4892173 -2.3178336 0.2675836
C 2.2989703 -1.1815194 0.1871650
C 4.0175682 1.1102660 -0.8962978
C 4.8284233 2.2458012 -0.9766159
H 4.9441001 4.3783032 -0.7008378
H 2.5861430 4.5822963 0.0451935
H 1.1525685 2.5829608 0.1955553
H 0.1151433 0.9148510 -1.3637499
H -1.3097391 -1.0906299 -1.2126007
H -0.4391187 -3.1689478 -0.1730168
H 1.8734872 -3.2256050 0.7251883
H 3.3064743 -1.2243591 0.5961269
H 4.4357690 0.1452625 -1.1756274
H 5.8600659 2.1526484 -1.3054765"""
mol_1 = qcl.Molecule(ATOMS_1, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_2 = """C 4.3140636 3.4949972 -0.6390619
C 2.9904080 3.6095644 -0.2221548
C 2.1807050 2.4730853 -0.1435790
C 2.6792894 1.2030518 -0.4787728
C 1.8256870 0.0063051 -0.3950750
C 1.0611958 -0.4163314 -1.4954650
C 0.2510949 -1.5525430 -1.4171317
C 0.1909197 -2.2856430 -0.2347848
C 0.9400352 -1.8841125 0.8682109
C 1.7504866 -0.7483065 0.7876480
C 4.0175682 1.1102660 -0.8962978
C 4.8284233 2.2458012 -0.9766159
H 4.9441001 4.3783032 -0.7008378
H 2.5861430 4.5822963 0.0451935
H 1.1525685 2.5829608 0.1955553
H 1.1027213 0.1357095 -2.4323088
H -0.3296074 -1.8644626 -2.2811943
H -0.4391125 -3.1689519 -0.1730112
H 0.8933617 -2.4517763 1.7937884
H 2.3188969 -0.4452181 1.6646865
H 4.4357690 0.1452625 -1.1756274
H 5.8600659 2.1526484 -1.3054765"""
mol_2 = qcl.Molecule(ATOMS_2, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_3 = """C 4.3140636 3.4949972 -0.6390619
C 2.9904080 3.6095644 -0.2221548
C 2.1807050 2.4730853 -0.1435790
C 2.6792894 1.2030518 -0.4787728
C 1.8256870 0.0063051 -0.3950750
C 1.8115689 -0.9467777 -1.4272381
C 1.0020660 -2.0833799 -1.3483917
C 0.1909202 -2.2856430 -0.2347790
C 0.1890650 -1.3532757 0.7994782
C 1.0001136 -0.2178602 0.7194230
C 4.0175682 1.1102660 -0.8962978
C 4.8284233 2.2458012 -0.9766159
H 4.9441001 4.3783032 -0.7008378
H 2.5861430 4.5822963 0.0451935
H 1.1525685 2.5829608 0.1955553
H 2.4465090 -0.8135811 -2.3008854
H 1.0087214 -2.8103128 -2.1562514
H -0.4391111 -3.1689522 -0.1730019
H -0.4449663 -1.5059260 1.6688553
H 0.9751094 0.5040726 1.5332641
H 4.4357690 0.1452625 -1.1756274
H 5.8600659 2.1526484 -1.3054765"""
mol_3 = qcl.Molecule(ATOMS_3, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_4 = """C 4.3140636 3.4949972 -0.6390619
C 2.9904080 3.6095644 -0.2221548
C 2.1807050 2.4730853 -0.1435790
C 2.6792894 1.2030518 -0.4787728
C 1.8256870 0.0063051 -0.3950750
C 2.3242719 -1.2637284 -0.7302689
C 1.5149126 -2.4003724 -0.6505560
C 0.1909173 -2.2856405 -0.2347747
C -0.3237852 -1.0362803 0.1016482
C 0.4874096 0.0990913 0.0224553
C 4.0175682 1.1102660 -0.8962978
C 4.8284233 2.2458012 -0.9766159
H 4.9441001 4.3783032 -0.7008378
H 2.5861430 4.5822963 0.0451935
H 1.1525685 2.5829608 0.1955553
H 3.3593336 -1.3769393 -1.0464657
H 1.9212724 -3.3741144 -0.9109620
H -0.4391154 -3.1689486 -0.1729945
H -1.3575223 -0.9421203 0.4235732
H 0.0622843 1.0674312 0.2788453
H 4.4357690 0.1452625 -1.1756274
H 5.8600659 2.1526484 -1.3054765"""
mol_4 = qcl.Molecule(ATOMS_4, basis="sto-3g", charge=0, spin=0, unit="angstrom")

CASES = [
    (0, "联苯 0 deg", mol_0, ATOMS_0),
    (45, "联苯 45 deg", mol_1, ATOMS_1),
    (90, "联苯 90 deg", mol_2, ATOMS_2),
    (135, "联苯 135 deg", mol_3, ATOMS_3),
    (180, "联苯 180 deg", mol_4, ATOMS_4),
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
    emit("联苯：刚性二面角相对能量", "二面角 (°)", "相对能量 (eV)", points)
