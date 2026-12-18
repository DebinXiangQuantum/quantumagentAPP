"""比较阿司匹林三个候选构象的相对能量。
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

# Three rigid candidates from one MMFF94s+ geometry; zero-based dihedral atoms 1,3,4,5, targets 30/60/90 degrees. Not an exhaustive conformer search or free energies.
# OpenChemLib 9.26.0，种子 20261125，显式氢，初始构象用 MMFF94s+ 优化。
# 未计入溶剂、热、色散及零点校正。定量研究需验证方法和基组的收敛性。
ATOMS_0 = """C -0.2348772 0.1302685 3.6311325
C 0.1660958 0.7712844 2.3363281
O 0.4179031 1.9619518 2.2021363
O 0.2243316 -0.2065002 1.3494123
C 0.5036732 0.3219207 0.0856644
C 1.2818070 1.4835499 0.0471623
C 1.6205717 2.0462300 -1.1818175
C 1.1939015 1.4437852 -2.3648807
C 0.4318226 0.2715094 -2.3231168
C 0.0825901 -0.3091517 -1.0938145
C -0.7023829 -1.5706673 -1.0424924
O -0.9979331 -2.2124080 -0.0513390
O -1.0892893 -1.9880236 -2.2635431
H 0.5349550 -0.5777761 3.9473810
H -1.1976159 -0.3736411 3.5139971
H -0.3405205 0.9018441 4.3991032
H 1.6144723 1.9516188 0.9693824
H 2.2156161 2.9555852 -1.2181830
H 1.4561796 1.8847544 -3.3239715
H 0.1182706 -0.1822864 -3.2606023
H -1.6014500 -2.8032081 -2.0795032"""
mol_0 = qcl.Molecule(ATOMS_0, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_1 = """C -0.2348772 0.1302685 3.6311325
C 0.1660958 0.7712844 2.3363281
O 0.4179031 1.9619518 2.2021363
O 0.2243316 -0.2065002 1.3494123
C 0.5036732 0.3219207 0.0856644
C 1.7121784 1.0119286 -0.0549103
C 2.0648611 1.5393517 -1.2955559
C 1.2197103 1.3669812 -2.3912905
C 0.0208125 0.6599799 -2.2515332
C -0.3492476 0.1212190 -1.0093145
C -1.6077585 -0.6560506 -0.8601827
O -1.9985127 -1.2379024 0.1349684
O -2.3389883 -0.6766231 -1.9914330
H 0.5349550 -0.5777761 3.9473810
H -1.1976159 -0.3736411 3.5139971
H -0.3405205 0.9018441 4.3991032
H 2.3703331 1.1448942 0.7991374
H 2.9975999 2.0866461 -1.4086680
H 1.4939768 1.7811475 -3.3589387
H -0.6166071 0.5334266 -3.1237745
H -3.1316508 -1.1986994 -1.7468361"""
mol_1 = qcl.Molecule(ATOMS_1, basis="sto-3g", charge=0, spin=0, unit="angstrom")

ATOMS_2 = """C -0.2348772 0.1302685 3.6311325
C 0.1660958 0.7712844 2.3363281
O 0.4179031 1.9619518 2.2021363
O 0.2243316 -0.2065002 1.3494123
C 0.5036732 0.3219207 0.0856644
C 1.8524298 0.4191652 -0.2717657
C 2.1990249 0.9109296 -1.5286671
C 1.2023552 1.2914401 -2.4267133
C -0.1460173 1.1750274 -2.0730487
C -0.5127348 0.6806767 -0.8115216
C -1.9439797 0.5270405 -0.4398064
O -2.3893580 0.0396863 0.5827835
O -2.7770866 0.9967531 -1.3885691
H 0.5349550 -0.5777761 3.9473810
H -1.1976159 -0.3736411 3.5139971
H -0.3405205 0.9018441 4.3991032
H 2.6281174 0.1216148 0.4282466
H 3.2460615 0.9997021 -1.8082401
H 1.4732717 1.6778308 -3.4067161
H -0.9036720 1.4717422 -2.7948826
H -3.6687425 0.8492508 -1.0092303"""
mol_2 = qcl.Molecule(ATOMS_2, basis="sto-3g", charge=0, spin=0, unit="angstrom")

CASES = [
    (1, "阿司匹林 conformer 1 (30 deg)", mol_0, ATOMS_0),
    (2, "阿司匹林 conformer 2 (60 deg)", mol_1, ATOMS_1),
    (3, "阿司匹林 conformer 3 (90 deg)", mol_2, ATOMS_2),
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
    emit("阿司匹林：候选构象相对能量", "构象序号", "相对能量 (eV)", points)
