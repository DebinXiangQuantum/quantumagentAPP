"""旋转 2,2′-联噻吩的环间单键，比较五个二面角的相对能量。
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
ATOMS_0 = """C -5.2300497 -2.7954092 1.6026457
C -5.1360849 -3.6095336 0.4994004
C -3.7992117 -3.6855402 0.0074769
C -2.9019409 -2.9285881 0.7449060
C -1.4745995 -2.7719322 0.5339182
C -0.6863204 -3.3438904 -0.4526682
C 0.6874194 -2.9703810 -0.3614317
C 0.9178468 -2.1206547 0.6938629
S -0.5111724 -1.7800841 1.5623465
S -3.7186987 -2.1321217 2.0364820
H -6.1146493 -2.5567966 2.1769827
H -5.9819033 -4.1268836 0.0634925
H -3.5198679 -4.2771248 -0.8560051
H -1.0686584 -4.0080997 -1.2183380
H 1.4629678 -3.3097785 -1.0370126
H 1.8580132 -1.6817666 0.9984608"""
mol_0 = qcl.Molecule(ATOMS_0, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_1 = """C -5.2300497 -2.7954092 1.6026457
C -5.1360849 -3.6095336 0.4994004
C -3.7992117 -3.6855402 0.0074769
C -2.9019409 -2.9285881 0.7449060
C -1.4745995 -2.7719322 0.5339182
C -0.8044552 -2.5442169 -0.6581075
C 0.6092448 -2.4412005 -0.4973765
C 0.9875816 -2.5926981 0.8151356
S -0.3521986 -2.8562016 1.8388068
S -3.7186987 -2.1321217 2.0364820
H -6.1146493 -2.5567966 2.1769827
H -5.9819033 -4.1268836 0.0634925
H -3.5198679 -4.2771248 -0.8560051
H -1.2984281 -2.4527550 -1.6179157
H 1.3086316 -2.2650420 -1.3053999
H 1.9879751 -2.5614963 1.2244703"""
mol_1 = qcl.Molecule(ATOMS_1, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_2 = """C -5.2300497 -2.7954092 1.6026457
C -5.1360849 -3.6095336 0.4994004
C -3.7992117 -3.6855402 0.0074769
C -2.9019409 -2.9285881 0.7449060
C -1.4745995 -2.7719322 0.5339182
C -0.8214660 -1.8237522 -0.2382502
C 0.5979886 -1.9644387 -0.2195351
C 0.9976235 -3.0179870 0.5672979
S -0.3293070 -3.8257292 1.2738076
S -3.7186987 -2.1321217 2.0364820
H -6.1146493 -2.5567966 2.1769827
H -5.9819033 -4.1268836 0.0634925
H -3.5198679 -4.2771248 -0.8560051
H -1.3315144 -1.0514669 -0.8013066
H 1.2864095 -1.3237950 -0.7568691
H 2.0066895 -3.3540899 0.7625830"""
mol_2 = qcl.Molecule(ATOMS_2, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_3 = """C -5.2300497 -2.7954092 1.6026457
C -5.1360849 -3.6095336 0.4994004
C -3.7992117 -3.6855402 0.0074769
C -2.9019409 -2.9285881 0.7449060
C -1.4745995 -2.7719322 0.5339182
C -0.7273881 -1.6045347 0.5609569
C 0.6602447 -1.8193764 0.3093367
C 0.9420901 -3.1473930 0.0955298
S -0.4559070 -4.1207307 0.1983178
S -3.7186987 -2.1321217 2.0364820
H -6.1146493 -2.5567966 2.1769827
H -5.9819033 -4.1268836 0.0634925
H -3.5198679 -4.2771248 -0.8560051
H -1.1485357 -0.6250909 0.7531309
H 1.4093189 -1.0374072 0.2872579
H 1.9031937 -3.5952569 -0.1166335"""
mol_3 = qcl.Molecule(ATOMS_3, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_4 = """C -5.2300497 -2.7954092 1.6026457
C -5.1360849 -3.6095336 0.4994004
C -3.7992117 -3.6855402 0.0074769
C -2.9019409 -2.9285881 0.7449060
C -1.4745995 -2.7719322 0.5339182
C -0.5773311 -2.0149792 1.2713491
C 0.7595442 -2.0909889 0.7794330
C 0.8535121 -2.9051117 -0.3238134
S -0.6578382 -3.5683983 -0.7576553
S -3.7186987 -2.1321217 2.0364820
H -6.1146493 -2.5567966 2.1769827
H -5.9819033 -4.1268836 0.0634925
H -3.5198679 -4.2771248 -0.8560051
H -0.8566785 -1.4233923 2.1348283
H 1.6053612 -1.5736407 1.2153456
H 1.7381143 -3.1437248 -0.8981463"""
mol_4 = qcl.Molecule(ATOMS_4, basis="sto-3g", charge=0, spin=0, unit="angstrom")

CASES = [
    (0, "2,2′-联噻吩 0 deg", mol_0, ATOMS_0),
    (45, "2,2′-联噻吩 45 deg", mol_1, ATOMS_1),
    (90, "2,2′-联噻吩 90 deg", mol_2, ATOMS_2),
    (135, "2,2′-联噻吩 135 deg", mol_3, ATOMS_3),
    (180, "2,2′-联噻吩 180 deg", mol_4, ATOMS_4),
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
    emit("2,2′-联噻吩：刚性二面角相对能量", "二面角 (°)", "相对能量 (eV)", points)
