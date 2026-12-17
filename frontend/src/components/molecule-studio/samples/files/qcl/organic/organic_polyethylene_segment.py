"""以正辛烷模拟聚乙烯有限链段，比较三个候选构象的相对能量。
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

# Three rigid candidates from one MMFF94s+ geometry; zero-based dihedral atoms 2,3,4,5, targets 60/180/300 degrees. Not an exhaustive conformer search or free energies. H-capped finite molecule; no periodic polymer or bulk prediction.
# OpenChemLib 9.26.0，种子 20261125，显式氢，初始构象用 MMFF94s+ 优化。
# 未计入溶剂、热、色散及零点校正。定量研究需验证方法和基组的收敛性。
ATOMS_0 = """C 6.2020841 2.7925832 -5.1841590
C 5.3225818 1.5542191 -5.2507939
C 4.6503932 1.2717476 -3.9074435
C 3.7666596 0.0253436 -3.9787251
C 3.0939297 -0.2574413 -2.6344063
C 2.2086353 0.9112257 -2.1984466
C 1.5364493 0.6285456 -0.8551377
C 0.6553889 1.7879817 -0.4181610
H 5.6144700 3.6773106 -4.9190110
H 6.9953456 2.6708020 -4.4396848
H 6.6727422 2.9758960 -6.1551322
H 5.9339316 0.6947147 -5.5494714
H 4.5606677 1.6956725 -6.0261535
H 5.4167296 1.1351974 -3.1346864
H 4.0435193 2.1360996 -3.6113515
H 3.0003230 0.1621274 -4.7513998
H 4.3737007 -0.8388956 -4.2746969
H 2.4880357 -1.1684778 -2.7112996
H 3.8602968 -0.4421276 -1.8717924
H 2.8143603 1.8224155 -2.1216235
H 1.4422675 1.0961558 -2.9610425
H 0.9262476 -0.2792546 -0.9276443
H 2.2983895 0.4470597 -0.0881861
H 1.2418329 2.7053545 -0.3048190
H -0.1379177 1.9750096 -1.1489286
H 0.1847612 1.5645870 0.5443961"""
mol_0 = qcl.Molecule(ATOMS_0, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_1 = """C 6.2020841 2.7925832 -5.1841590
C 5.3225818 1.5542191 -5.2507939
C 4.6503932 1.2717476 -3.9074435
C 3.7666596 0.0253436 -3.9787251
C 3.0939297 -0.2574413 -2.6344063
C 2.2101962 -1.5038455 -2.7056891
C 1.5380325 -1.7863357 -1.3623291
C 0.6585581 -3.0247193 -1.4289534
H 5.6144700 3.6773106 -4.9190110
H 6.9953456 2.6708020 -4.4396848
H 6.6727422 2.9758960 -6.1551322
H 5.9339316 0.6947147 -5.5494714
H 4.5606677 1.6956725 -6.0261535
H 5.4167296 1.1351974 -3.1346864
H 4.0435193 2.1360996 -3.6113515
H 3.0003230 0.1621274 -4.7513998
H 4.3737007 -0.8388956 -4.2746969
H 3.8602676 -0.3942271 -1.8617334
H 2.4868903 0.6067979 -2.3384312
H 1.4438478 -1.3672873 -3.4784330
H 2.8170667 -2.3681923 -3.0018043
H 2.2999603 -1.9277762 -0.5869806
H 0.9266672 -0.9268470 -1.0636383
H -0.1347161 -2.9029531 -2.1734162
H 1.2461915 -3.9094308 -1.6941113
H 0.1879183 -3.2080468 -0.4579739"""
mol_1 = qcl.Molecule(ATOMS_1, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_2 = """C 6.2020841 2.7925832 -5.1841590
C 5.3225818 1.5542191 -5.2507939
C 4.6503932 1.2717476 -3.9074435
C 3.7666596 0.0253436 -3.9787251
C 3.0939297 -0.2574413 -2.6344063
C 4.1287753 -0.4883207 -1.5319641
C 3.4564476 -0.7708694 -0.1886984
C 4.4818263 -1.0009479 0.9100146
H 5.6144700 3.6773106 -4.9190110
H 6.9953456 2.6708020 -4.4396848
H 6.6727422 2.9758960 -6.1551322
H 5.9339316 0.6947147 -5.5494714
H 4.5606677 1.6956725 -6.0261535
H 5.4167296 1.1351974 -3.1346864
H 4.0435193 2.1360996 -3.6113515
H 3.0003230 0.1621274 -4.7513998
H 4.3737007 -0.8388956 -4.2746969
H 2.4488380 0.5866574 -2.3617127
H 2.4499514 -1.1407191 -2.7245162
H 4.7740672 -1.3323363 -1.8045579
H 4.7729614 0.3948370 -1.4418085
H 2.8132770 0.0717904 0.0905155
H 2.8144042 -1.6554632 -0.2722371
H 5.1212982 -1.8582242 0.6765859
H 5.1201605 -0.1213935 1.0413518
H 3.9793483 -1.2011103 1.8615202"""
mol_2 = qcl.Molecule(ATOMS_2, basis="sto-3g", charge=0, spin=0, unit="angstrom")

CASES = [
    (1, "聚乙烯有限链段（正辛烷 C8H18） conformer 1 (60 deg)", mol_0, ATOMS_0),
    (2, "聚乙烯有限链段（正辛烷 C8H18） conformer 2 (180 deg)", mol_1, ATOMS_1),
    (3, "聚乙烯有限链段（正辛烷 C8H18） conformer 3 (300 deg)", mol_2, ATOMS_2),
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
    emit("聚乙烯有限链段（正辛烷 C8H18）：候选构象相对能量", "构象序号", "相对能量 (eV)", points)
