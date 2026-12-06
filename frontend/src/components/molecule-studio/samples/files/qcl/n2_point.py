# 上游 QCL 介绍截图中的示例（节选），已补上 QCL 必填的基组参数 basis。
import qcl

@qcl.workflow
def n2_point(d, cpu, gpu, qpu):
    mol = qcl.Molecule(f"N 0 0 0; N 0 0 {d}", "cc-pvdz")
    mf = qcl.scf.rhf(mol).to(gpu)
    act = qcl.active_space(mf.to(cpu), CAS).to(cpu)
    t2 = qcl.ccsd.amplitudes(act).to(cpu)
    lucj = qcl.kernels.lucj(act, params=t2)
    bits = qcl.sample(lucj, shots=4000).to(qpu)
    return qcl.sqd.diagonalize(act, bits.to(cpu)).to(cpu)

plan = n2_point.compile(1.1, cpu, gpu, mq02)
plan.estimate()  # 运行前：比特数、shots、费用
plan.run()       # 结果带误差、单位、出处
