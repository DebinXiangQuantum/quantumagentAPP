/**
 * 基于 OpenChemLib 的结构运算（纯函数，传入已加载的 OCL 模块）。
 * 浏览器里在 Web Worker 中调用，测试里直接调用。
 *
 * 注意：OpenChemLib 读写 Molfile 时会翻转 y/z 并按平均键长缩放坐标，
 * 所以用户文件里的 3D 坐标从不经它中转；这里只用它生成新坐标（3D 构象、2D 排布）。
 */
import type * as OCLModule from 'openchemlib';
import { assignBondOrders, type BondSpec } from './bondPerception';
import { getElementByZ } from './elements';
import type { BondOrder, MolAtom, MolBond, Vec3 } from './model';

type OCL = typeof OCLModule;
type OclMolecule = OCLModule.Molecule;

/** 固定随机种子，保证同一结构每次生成的构象一致。 */
export const CONFORMER_SEED = 20261125;

export interface PlainMolecule {
  atoms: MolAtom[];
  bonds: MolBond[];
  coords: Vec3[];
}

export interface Generate3DResult {
  molecule: PlainMolecule;
  /** 结构的规范编码（不含坐标），用于判断画板内容是否变化 */
  idcode: string;
  warnings: string[];
}

export interface To2DResult {
  /** 2D Molfile（隐去氢原子），可直接送入 Ketcher */
  molfile: string;
  /** OpenChemLib 生成的 2D 结构 SVG（未做主题配色） */
  svg: string;
  idcode: string;
}

function radicalElectrons(OCL: OCL, state: number): number {
  if (state === OCL.Molecule.cAtomRadicalStateD) return 1;
  if (state === OCL.Molecule.cAtomRadicalStateT) return 2;
  return 0;
}

/** 把 OCL 分子转成普通对象；离域（芳香）键用价态规则做 Kekulé 化。 */
export function oclToPlain(OCL: OCL, mol: OclMolecule): PlainMolecule {
  const n = mol.getAllAtoms();
  const atoms: MolAtom[] = [];
  const coords: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const z = mol.getAtomicNo(i);
    atoms.push({
      element: getElementByZ(z)?.symbol ?? mol.getAtomLabel(i),
      charge: mol.getAtomCharge(i),
      radical: radicalElectrons(OCL, mol.getAtomRadical(i)),
    });
    // 换回 Molfile 的坐标朝向（OCL 内部 y、z 取反）
    coords.push([mol.getAtomX(i), -mol.getAtomY(i), -mol.getAtomZ(i)]);
  }
  const specs: BondSpec[] = [];
  for (let b = 0; b < mol.getAllBonds(); b++) {
    const deloc = mol.isDelocalizedBond(b);
    const order = Math.min(3, Math.max(1, mol.getBondOrder(b))) as BondOrder;
    specs.push({
      a: mol.getBondAtom(0, b),
      b: mol.getBondAtom(1, b),
      order: deloc ? 1 : order,
      kind: deloc ? 'aromatic' : 'fixed',
    });
  }
  let bonds: MolBond[] = specs.map((s, b) => ({
    a: s.a,
    b: s.b,
    order: Math.min(3, Math.max(1, mol.getBondOrder(b))) as BondOrder,
  }));
  if (specs.some((s) => s.kind === 'aromatic')) {
    const res = assignBondOrders(
      atoms.map((a) => a.element),
      specs,
      {
        totalCharge: atoms.reduce((s, a) => s + a.charge, 0),
        unpairedElectrons: atoms.reduce((s, a) => s + a.radical, 0),
        presetCharges: atoms.map((a) => a.charge),
      },
    );
    if (res.status !== 'fallback') bonds = res.bonds;
  }
  return { atoms, bonds, coords };
}

/** 从 Molfile（通常是画板上的 2D 结构）生成 3D 构象：补氢 → 构象 → MMFF94s+ 优化。 */
export function generate3DFromMolfile(OCL: OCL, molfile: string): Generate3DResult | null {
  const mol = OCL.Molecule.fromMolfile(molfile);
  if (mol.getAllAtoms() === 0) return null;
  const idcode = mol.getIDCode();
  const conformer = new OCL.ConformerGenerator(CONFORMER_SEED).getOneConformerAsMolecule(mol);
  if (!conformer) {
    throw new Error('无法为当前结构生成 3D 构象，请检查价态与电荷是否合理。');
  }
  const warnings: string[] = [];
  try {
    new OCL.ForceFieldMMFF94(conformer, OCL.ForceFieldMMFF94.MMFF94SPLUS, {}).minimise({ maxIts: 4000 });
  } catch {
    warnings.push('当前结构不支持 MMFF94 力场优化，显示的是未优化的构象。');
  }
  return { molecule: oclToPlain(OCL, conformer), idcode, warnings };
}

/** 由带 3D 坐标的 Molfile 生成 2D 结构：隐去氢原子、自动排布坐标，输出 Molfile 与 SVG。 */
export function to2D(OCL: OCL, molfile: string, width = 480, height = 360): To2DResult {
  const mol = OCL.Molecule.fromMolfile(molfile);
  mol.removeExplicitHydrogens(true);
  mol.inventCoordinates();
  // 固定画布 + 限制平均键长：小分子不会被放得过大，大分子自动缩小以适应画布
  const svg = mol.toSVG(width, height, undefined, {
    maxAVBL: 60,
    factorTextSize: 1.25,
    suppressChiralText: true,
    noStereoProblem: true,
  });
  return { molfile: mol.toMolfile(), svg, idcode: mol.getIDCode() };
}

/** 结构的规范编码（与坐标无关）。 */
export function idcodeOf(OCL: OCL, molfile: string): string {
  const mol = OCL.Molecule.fromMolfile(molfile);
  return mol.getAllAtoms() === 0 ? '' : mol.getIDCode();
}
