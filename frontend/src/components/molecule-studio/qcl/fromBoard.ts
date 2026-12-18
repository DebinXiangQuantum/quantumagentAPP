/** 用明确指示的笛卡尔坐标生成独立 CPU 单点示例，不猜测如何改写已有循环或任务。 */
import { electronCount, isMultiplicityConsistent } from '../chem/model';
import type { BoardSnapshot } from '../store/appStore';

export function singlePointProgram(snapshot: BoardSnapshot): string {
  const { atoms, coords, totalCharge, multiplicity } = snapshot.molecule;
  const electrons = electronCount(atoms, totalCharge);
  if (electrons < 1 || multiplicity > electrons + 1 || !isMultiplicityConsistent(electrons, multiplicity))
    throw new Error('请先检查画板的总电荷和自旋多重度。');
  const xyz = atoms.map((atom, i) => atom.element + ' ' + coords[i].join(' ')).join('\n');
  return [
    '# 画板结构的 CPU 单点计算，坐标单位 Å；请按需更换基组。',
    'import qcl',
    '',
    '@qcl.workflow',
    'def single_point(molecule, cpu):',
    '    return qcl.scf.hf(molecule).to(cpu).energy',
    '',
    'if __name__ == "__main__":',
    '    mol = qcl.Molecule("""' +
      xyz +
      '""", basis="sto-3g", charge=' +
      totalCharge +
      ', spin=' +
      (multiplicity - 1) +
      ', unit="angstrom")',
    '    plan = single_point.compile(mol, qcl.Cluster.local().cpus[0])',
    '    print("Energy (Ha):", plan.run().value)',
    '',
  ].join('\n');
}
