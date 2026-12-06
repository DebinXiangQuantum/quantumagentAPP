import type { MolAtom, Vec3 } from '../model';

export type FileFormat = 'xyz' | 'pdb' | 'mol2' | 'sdf';

export const FORMAT_LABELS: Record<FileFormat, string> = {
  xyz: 'XYZ',
  pdb: 'PDB',
  mol2: 'MOL2',
  sdf: 'SDF / MOL',
};

/** 'aromatic'：芳香键，需要 Kekulé 化；'unknown'：只知道连着，键级待推断。 */
export type ParsedBondOrder = 1 | 2 | 3 | 'aromatic' | 'unknown';

export interface ParsedBond {
  a: number;
  b: number;
  order: ParsedBondOrder;
}

/** 解析器输出的单个分子（尚未做成键推断）。 */
export interface ParsedStructure {
  name: string;
  atoms: MolAtom[];
  coords: Vec3[];
  /** 文件给出的化学键；null 表示文件没有，需要按距离推断 */
  bonds: ParsedBond[] | null;
  /** 文件是否给出了形式电荷 */
  hasChargeInfo: boolean;
  /** 由部分电荷等信息估计出的总电荷（如 mol2 的部分电荷之和） */
  suggestedTotalCharge?: number;
  /** 只有 2D 坐标（需要自动生成 3D 结构） */
  is2D: boolean;
}

export interface ParseOutput {
  format: FileFormat;
  structures: ParsedStructure[];
  warnings: string[];
}

/** 解析失败；message 是给用户看的中文说明。 */
export class FileParseError extends Error {
  readonly line?: number;

  constructor(message: string, line?: number) {
    super(message);
    this.name = 'FileParseError';
    this.line = line;
  }
}

const NUMBER_RE = /^[-+]?(\d+\.?\d*|\.\d+)([eEdD][-+]?\d+)?$/;

/** 解析数字，支持 Fortran 风格的 D 指数；不是数字时返回 NaN。 */
export function parseNumber(raw: string | undefined): number {
  if (raw === undefined) return NaN;
  const s = raw.trim();
  if (!NUMBER_RE.test(s)) return NaN;
  return Number(s.replace(/[dD]/, 'e'));
}

export function splitLines(text: string): string[] {
  return text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
}

export function preview(s: string, max = 24): string {
  const t = s.trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}
