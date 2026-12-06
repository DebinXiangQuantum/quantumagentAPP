# 反应能 H2 → 2 H：一段程序里有两个分子；H 原子是开壳层，spin=1（一个未成对电子）。
import qcl


@qcl.workflow
def reaction_energy(species, cpu):
    total = None
    for molecule, active, coefficient in species:
        mean_field = qcl.scf.hf(molecule).to(cpu)
        space = qcl.active_space(mean_field, active).to(cpu)
        energy = qcl.fci.solve(space.hamiltonian, space.sector).to(cpu).energy
        total = coefficient * energy if total is None else total + coefficient * energy
    return total


if __name__ == "__main__":
    cpu = qcl.Cluster.local().cpus[0]
    plan = reaction_energy.compile([
        (qcl.Molecule("H 0 0 0; H 0 0 0.74", "sto-3g"), qcl.Active(2, 2), -1),
        (qcl.Molecule("H 0 0 0", "sto-3g", spin=1), qcl.Active(1, 1), 2),
    ], cpu)
    print(plan.run())
