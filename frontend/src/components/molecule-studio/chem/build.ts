/**
 * 把解析器输出（ParsedStructure）转成统一分子数据（MoleculeData）：
 * 补全化学键（按需推断）、形式电荷、自由基，并给出范围提示。
 */
import {
  assignBondOrders,
  bondCutoff,
  formatSigned,
  perceiveBonds,
  type BondSpec,
} from './bondPerception';
import { isTransitionMetal } from './elements';
import {
  defaultMultiplicity,
  distance,
  electronCount,
  type BondOrder,
  type MolAtom,
  type MolBond,
  type MoleculeData,
  type MoleculeSourceKind,
} from './model';
import type { ParsedStructure } from './parsers/types';

/** 第一阶段支持的原子数上限（超过时提示，但仍尽量显示）。 */
export const MAX_SUPPORTED_ATOMS = 100;

export interface BuildOptions {
  /** 用户设置的总电荷；不给时用文件里的信息，没有则为 0 */
  totalCharge?: number;
  /** 用户设置的自旋多重度；不给时按电子数推算 */
  multiplicity?: number;
  sourceKind?: MoleculeSourceKind;
  sourceLabel: string;
}

/** 文件本身给出的总电荷（没有信息时为 0）。 */
export function fileTotalCharge(s: ParsedStructure): number {
  if (s.hasChargeInfo) return s.atoms.reduce((sum, a) => sum + a.charge, 0);
  return s.suggestedTotalCharge ?? 0;
}

export function buildMolecule(s: ParsedStructure, opts: BuildOptions): MoleculeData {
  const elements = s.atoms.map((a) => a.element);
  const totalCharge = opts.totalCharge ?? fileTotalCharge(s);
  const electrons = electronCount(s.atoms, totalCharge);
  const multiplicity = opts.multiplicity ?? defaultMultiplicity(electrons);
  const presetCharges = s.hasChargeInfo ? s.atoms.map((a) => a.charge) : undefined;
  const warnings: string[] = [];
  let atoms: MolAtom[] = s.atoms.map((a) => ({ ...a }));
  let bonds: MolBond[];
  let bondsPerceived = false;

  const applyCharges = (charges: number[], radicals: number[]) => {
    atoms = atoms.map((a, i) => ({ ...a, charge: charges[i], radical: Math.max(a.radical, radicals[i]) }));
  };

  if (s.bonds === null || s.bonds.every((b) => b.order === 'unknown')) {
    // 没有键（xyz）或只有连接关系（PDB CONECT）：推断
    const res = perceiveBonds(elements, s.coords, {
      totalCharge,
      multiplicity,
      connectivity: s.bonds ? s.bonds.map((b) => [b.a, b.b] as [number, number]) : undefined,
    });
    bonds = res.bonds;
    applyCharges(res.charges, res.radicals);
    warnings.push(...res.warnings);
    bondsPerceived = true;
  } else if (s.bonds.some((b) => b.order === 'aromatic' || b.order === 'unknown')) {
    // 有芳香键或未知键型：只对这部分做 Kekulé 化 / 推断
    const specs: BondSpec[] = s.bonds.map((b) => ({
      a: b.a,
      b: b.b,
      order: typeof b.order === 'number' ? b.order : 1,
      kind: b.order === 'aromatic' ? 'aromatic' : b.order === 'unknown' ? 'free' : 'fixed',
    }));
    const res = assignBondOrders(elements, specs, {
      totalCharge,
      unpairedElectrons: Math.max(0, multiplicity - 1),
      presetCharges,
      coords: s.coords,
    });
    bonds = res.bonds;
    applyCharges(res.charges, res.radicals);
    warnings.push(...res.warnings);
  } else {
    bonds = s.bonds.map((b) => ({ a: b.a, b: b.b, order: b.order as BondOrder }));
    if (!s.hasChargeInfo) {
      // 键级已给定、文件没写电荷：按成键数补出形式电荷（如季铵 N⁺）
      const res = assignBondOrders(
        elements,
        bonds.map((b) => ({ ...b, kind: 'fixed' as const })),
        { totalCharge, unpairedElectrons: Math.max(0, multiplicity - 1) },
      );
      if (res.status !== 'fallback') applyCharges(res.charges, atoms.map((a) => a.radical));
    }
  }

  const sumCharges = atoms.reduce((sum, a) => sum + a.charge, 0);
  if (sumCharges !== totalCharge && !warnings.some((w) => w.includes('形式电荷之和'))) {
    warnings.push(`各原子形式电荷之和为 ${formatSigned(sumCharges)}，与总电荷 ${formatSigned(totalCharge)} 不一致。`);
  }
  warnings.push(...scopeWarnings(elements, bondsPerceived));

  return {
    name: s.name || opts.sourceLabel,
    atoms,
    bonds,
    coords: s.coords.map((c) => [c[0], c[1], c[2]]),
    totalCharge,
    multiplicity,
    source: { kind: opts.sourceKind ?? 'file', label: opts.sourceLabel },
    bondsPerceived,
    geometryGenerated: false,
    warnings,
  };
}

export function scopeWarnings(elements: readonly string[], bondsPerceived: boolean): string[] {
  const out: string[] = [];
  if (elements.length > MAX_SUPPORTED_ATOMS) {
    out.push(`原子数为 ${elements.length}，超出第一阶段支持的范围（约 ${MAX_SUPPORTED_ATOMS} 个原子以内），2D 结构可能难以阅读。`);
  }
  const metals = [...new Set(elements.filter(isTransitionMetal))];
  if (metals.length > 0) {
    out.push(`含过渡金属（${metals.join('、')}），超出第一阶段支持范围，化学键与键级可能不准确。`);
  }
  if (bondsPerceived && !elements.includes('H') && elements.filter((e) => e === 'C').length >= 3) {
    out.push('结构中没有氢原子；如果原文件省略了氢，推断出的键级可能偏高。');
  }
  return out;
}

/**
 * 3D 显示用的键：由距离推断出的键在被拉长到超出成键距离后不再画出
 * （例如拖动键长参数时），2D 结构保持原有成键关系。
 */
export function bondsForDisplay3D(mol: MoleculeData): MolBond[] {
  if (!mol.bondsPerceived) return mol.bonds;
  return mol.bonds.filter(
    (b) => distance(mol.coords[b.a], mol.coords[b.b]) <= bondCutoff(mol.atoms[b.a].element, mol.atoms[b.b].element),
  );
}
