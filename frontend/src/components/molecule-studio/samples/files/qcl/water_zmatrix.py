# 水分子：原子用 Z-matrix 内坐标给出（PySCF 写法），单位为 bohr。
import qcl


@qcl.workflow
def water_energy(molecule, cpu):
    return qcl.scf.rhf(molecule).to(cpu).energy


if __name__ == "__main__":
    water = qcl.Molecule("""
        O
        H 1 1.809
        H 1 1.809 2 104.52
    """, basis="6-31g", unit="bohr")
    plan = water_energy.compile(water, qcl.Cluster.local().cpus[0])
    print(plan.run())
