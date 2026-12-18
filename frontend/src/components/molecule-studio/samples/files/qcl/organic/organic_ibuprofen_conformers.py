"""固定布洛芬的对映体，比较三个候选构象的相对能量。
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

# Three rigid candidates from one MMFF94s+ geometry; zero-based dihedral atoms 0,1,3,4, targets 60/180/300 degrees. Not an exhaustive conformer search or free energies.
# OpenChemLib 9.26.0，种子 20261125，显式氢，初始构象用 MMFF94s+ 优化。
# 未计入溶剂、热、色散及零点校正。定量研究需验证方法和基组的收敛性。
ATOMS_0 = """C -4.1225095 6.1562261 -1.0568179
C -3.4064877 4.8221696 -1.2817288
C -3.8858071 4.1947183 -2.5932489
C -3.6443130 3.8925072 -0.0756075
C -5.0999753 3.5778862 0.1743083
C -5.7995003 2.7217113 -0.6839618
C -7.1472970 2.4329866 -0.4570510
C -7.8260000 2.9950101 0.6340725
C -9.2901650 2.6936171 0.8959214
C -10.1873864 3.1876151 -0.2411299
C -9.5247889 1.2157816 1.1477249
O -9.8147466 0.3646918 0.3214666
O -9.3645960 0.8740964 2.4439290
C -7.1214071 3.8490080 1.4938078
C -5.7732043 4.1372772 1.2661635
H -3.9424543 6.8405916 -1.8926909
H -5.2045831 6.0157730 -0.9606354
H -3.7608126 6.6428679 -0.1448394
H -2.3334938 5.0316351 -1.3771596
H -3.3222243 3.2868166 -2.8296777
H -4.9483638 3.9334515 -2.5437690
H -3.7482063 4.8901884 -3.4282848
H -3.1202777 2.9399461 -0.2319197
H -3.1966528 4.3295310 0.8267391
H -5.2975029 2.2704196 -1.5370193
H -7.6609173 1.7594185 -1.1411836
H -9.6184216 3.2243315 1.8001597
H -9.9699108 2.6814288 -1.1883247
H -11.2417375 3.0003154 -0.0086873
H -10.0609933 4.2641384 -0.4005430
H -9.4990897 -0.0965211 2.4503447
H -7.6156918 4.2986727 2.3524254
H -5.2528654 4.8056243 1.9485607"""
mol_0 = qcl.Molecule(ATOMS_0, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_1 = """C -4.1225095 6.1562261 -1.0568179
C -3.4064877 4.8221696 -1.2817288
C -3.8858071 4.1947183 -2.5932489
C -3.6443130 3.8925072 -0.0756075
C -2.9749864 2.5448475 -0.2029348
C -1.5857227 2.4269445 -0.0802833
C -0.9642275 1.1818422 -0.2022269
C -1.7191276 0.0261097 -0.4501517
C -1.0613660 -1.3347487 -0.5865190
C -0.1107160 -1.3923644 -1.7843800
C -0.3343592 -1.7387174 0.6826230
O 0.8394922 -1.5400319 0.9541542
O -1.1367378 -2.3679314 1.5674020
C -3.1106037 0.1472136 -0.5686283
C -3.7315263 1.3930483 -0.4464697
H -3.9424543 6.8405916 -1.8926909
H -5.2045831 6.0157730 -0.9606354
H -3.7608126 6.6428679 -0.1448394
H -2.3334938 5.0316351 -1.3771596
H -3.3222243 3.2868166 -2.8296777
H -4.9483638 3.9334515 -2.5437690
H -3.7482063 4.8901884 -3.4282848
H -3.2650840 4.3670312 0.8395054
H -4.7221040 3.7600757 0.0870191
H -0.9758410 3.3065765 0.1137903
H 0.1179603 1.1242092 -0.0969403
H -1.8306550 -2.0981464 -0.7667288
H 0.7270279 -0.6937140 -1.6805968
H 0.3160689 -2.3961706 -1.8892365
H -0.6365245 -1.1482720 -2.7140221
H -0.5565240 -2.5259228 2.3411065
H -3.7271022 -0.7293827 -0.7563735
H -4.8128032 1.4569305 -0.5457958"""
mol_1 = qcl.Molecule(ATOMS_1, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_2 = """C -4.1225095 6.1562261 -1.0568179
C -3.4064877 4.8221696 -1.2817288
C -3.8858071 4.1947183 -2.5932489
C -3.6443130 3.8925072 -0.0756075
C -3.1403310 4.4510640 1.2337486
C -3.8081871 5.5106814 1.8583904
C -3.3409705 6.0317425 3.0673612
C -2.1941763 5.5043113 3.6787025
C -1.6713631 6.0580048 4.9914370
C -1.2390547 7.5203752 4.8629535
C -2.6843533 5.9047488 6.1107290
O -3.5272858 6.7172705 6.4577238
O -2.5956740 4.7119841 6.7368311
C -1.5299525 4.4406341 3.0523592
C -1.9979803 3.9199511 1.8430574
H -3.9424543 6.8405916 -1.8926909
H -5.2045831 6.0157730 -0.9606354
H -3.7608126 6.6428679 -0.1448394
H -2.3334938 5.0316351 -1.3771596
H -3.3222243 3.2868166 -2.8296777
H -4.9483638 3.9334515 -2.5437690
H -3.7482063 4.8901884 -3.4282848
H -4.7194919 3.6985283 0.0374492
H -3.1870550 2.9121535 -0.2638642
H -4.7011995 5.9378936 1.4074013
H -3.8864706 6.8531140 3.5292221
H -0.7766382 5.4978595 5.2960049
H -2.0769570 8.1774068 4.6042503
H -0.8232974 7.8835170 5.8095480
H -0.4722832 7.6357590 4.0889779
H -3.3243356 4.7345712 7.3916366
H -0.6399533 4.0045178 3.5011843
H -1.4604588 3.0961861 1.3787425"""
mol_2 = qcl.Molecule(ATOMS_2, basis="sto-3g", charge=0, spin=0, unit="angstrom")

CASES = [
    (1, "布洛芬（固定单一对映体） conformer 1 (60 deg)", mol_0, ATOMS_0),
    (2, "布洛芬（固定单一对映体） conformer 2 (180 deg)", mol_1, ATOMS_1),
    (3, "布洛芬（固定单一对映体） conformer 3 (300 deg)", mol_2, ATOMS_2),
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
    emit("布洛芬（固定单一对映体）：候选构象相对能量", "构象序号", "相对能量 (eV)", points)
