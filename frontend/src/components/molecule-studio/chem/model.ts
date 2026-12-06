import { getElement } from './elements';

/** 三维坐标，单位 Å。 */
export type Vec3 = [number, number, number];

export type BondOrder = 1 | 2 | 3;

export interface MolAtom {
  /** 标准元素符号，如 "C"、"Cl" */
  element: string;
  /** 形式电荷 */
  charge: number;
  /** 未成对电子数；0 表示不是自由基 */
  radical: number;
}

export interface MolBond {
  a: number;
  b: number;
  order: BondOrder;
}

export type MoleculeSourceKind = 'board' | 'qcl' | 'file';

/** 统一分子数据：三个标签的分子都先转成它，再生成 2D 结构与 3D 预览。 */
export interface MoleculeData {
  name: string;
  atoms: MolAtom[];
  bonds: MolBond[];
  /** 3D 坐标（Å），与 atoms 一一对应 */
  coords: Vec3[];
  totalCharge: number;
  multiplicity: number;
  source: { kind: MoleculeSourceKind; label: string };
  /** 化学键是否由原子间距离推断得到 */
  bondsPerceived: boolean;
  /** 3D 坐标是否由程序自动生成（而不是文件给出） */
  geometryGenerated: boolean;
  /** 给用户看的提示（中文） */
  warnings: string[];
}

export function atomicNumber(symbol: string): number {
  const el = getElement(symbol);
  if (!el) throw new Error(`未知元素：${symbol}`);
  return el.z;
}

/** 电子总数 = 各原子序数之和 − 总电荷。 */
export function electronCount(atoms: readonly MolAtom[], totalCharge: number): number {
  let sum = 0;
  for (const a of atoms) sum += atomicNumber(a.element);
  return sum - totalCharge;
}

/** 默认自旋多重度：电子数为偶数取 1，为奇数取 2。 */
export function defaultMultiplicity(electrons: number): number {
  return Math.abs(electrons) % 2 === 0 ? 1 : 2;
}

/** 电子数奇偶与自旋多重度是否匹配：偶数电子对应奇数多重度，反之亦然。 */
export function isMultiplicityConsistent(electrons: number, multiplicity: number): boolean {
  if (!Number.isInteger(multiplicity) || multiplicity < 1) return false;
  return Math.abs(electrons) % 2 !== multiplicity % 2;
}

export function sumFormalCharges(atoms: readonly MolAtom[]): number {
  return atoms.reduce((s, a) => s + a.charge, 0);
}

/** Hill 体系分子式：有碳时 C、H 在前，其余按字母序；无碳时全部按字母序。 */
export function hillFormula(symbols: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const s of symbols) counts.set(s, (counts.get(s) ?? 0) + 1);
  const keys = [...counts.keys()];
  const hasC = counts.has('C');
  const ordered = hasC
    ? ['C', ...(counts.has('H') ? ['H'] : []), ...keys.filter((k) => k !== 'C' && k !== 'H').sort()]
    : keys.sort();
  return ordered.map((k) => (counts.get(k) === 1 ? k : `${k}${counts.get(k)}`)).join('');
}

export function moleculeFormula(mol: Pick<MoleculeData, 'atoms'>): string {
  return hillFormula(mol.atoms.map((a) => a.element));
}

export function distance(p: Vec3, q: Vec3): number {
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}
