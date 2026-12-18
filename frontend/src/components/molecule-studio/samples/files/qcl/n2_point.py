"""N₂ 单点能量。d 单位为 Å，在本地 CPU 上运行 RHF/cc-pVDZ。"""
import qcl


@qcl.workflow
def n2_point(d, cpu):
    mol = qcl.Molecule(f"N 0 0 0; N 0 0 {d}", "cc-pvdz")
    return qcl.scf.rhf(mol).to(cpu).energy


if __name__ == "__main__":
    cpu = qcl.Cluster.local().cpus[0]
    plan = n2_point.compile(1.1, cpu)
    print("N₂ RHF energy (Ha):", plan.run().value)
