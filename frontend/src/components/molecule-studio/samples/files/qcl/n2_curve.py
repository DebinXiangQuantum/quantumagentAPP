# N2 解离曲线：遍历一组键长，每个键长一条 GPU → QPU → CPU 流水线。
# 键长序列经 compile() 传入；页面会把 for 循环里的 distance 做成可拖动的滑块。
import argparse

import qcl

DISTANCES = (0.9, 1.0, 1.098, 1.2, 1.4, 1.6, 1.9, 2.2)  # angstrom


@qcl.workflow
def n2_curve(distances, cpu, lanes, basis="cc-pvdz", shots=4000):
    curve = []
    for index, distance in enumerate(distances):
        gpu, qpu = lanes[index % len(lanes)]
        molecule = qcl.Molecule(f"N 0 0 0; N 0 0 {distance}", basis)
        mean_field = qcl.scf.rhf(molecule).to(gpu)
        space = qcl.active_space(mean_field.to(cpu), qcl.Active(10, 8)).to(cpu)
        amplitudes = qcl.ccsd.amplitudes(space).to(cpu)
        kernel = qcl.kernels.lucj(space, params=amplitudes)
        bits = qcl.sample(kernel, shots=shots).to(qpu)
        curve.append(qcl.sqd.diagonalize(space.hamiltonian, bits.to(cpu), space.sector).to(cpu))
    return curve


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--distances", type=float, nargs="+", default=DISTANCES)
    args = parser.parse_args()
    cluster = qcl.Cluster.local()
    plan = n2_curve.compile(tuple(args.distances), cluster.cpus[0],
                            [(cluster.gpus[0], cluster.qpus[0])], strict_transfers=True)
    print(plan.explain())
