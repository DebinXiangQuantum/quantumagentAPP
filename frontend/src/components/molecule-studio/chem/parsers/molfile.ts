import { normalizeElementSymbol } from '../elements';
import type { MolAtom, MolBond, Vec3 } from '../model';
import {
  FileParseError,
  parseNumber,
  preview,
  splitLines,
  type ParseOutput,
  type ParsedBond,
  type ParsedBondOrder,
  type ParsedStructure,
} from './types';

/* ------------------------------------------------------------------ */
/* 读取：MDL Molfile V2000 / V3000，以及由 $$$$ 分隔的 SDF            */
/* ------------------------------------------------------------------ */

const V2000_CHARGE: Record<number, number> = { 1: 3, 2: 2, 3: 1, 5: -1, 6: -2, 7: -3 };

function bondOrderOf(type: number): ParsedBondOrder {
  if (type === 1 || type === 2 || type === 3) return type;
  if (type === 4) return 'aromatic';
  return 'unknown';
}

/** M  RAD 的取值：1 单线态（两个成对电子），2 二重态（1 个未成对电子），3 三重态（2 个）。 */
function radicalElectrons(code: number): number {
  if (code === 2) return 1;
  if (code === 3) return 2;
  return 0;
}

function finishStructure(
  name: string,
  dimCode: string,
  atoms: MolAtom[],
  coords: Vec3[],
  bonds: ParsedBond[],
  hasChargeInfo: boolean,
): ParsedStructure {
  const allZ0 = coords.every((c) => Math.abs(c[2]) < 1e-4);
  const is2D = dimCode === '2D' || (dimCode !== '3D' && allZ0 && coords.length > 1);
  return { name: name.trim(), atoms, coords, bonds, hasChargeInfo, is2D };
}

function parseV2000(lines: string[], offset: number): ParsedStructure {
  const name = lines[0] ?? '';
  const dimCode = (lines[1] ?? '').slice(20, 22).toUpperCase();
  const counts = lines[3] ?? '';
  let nAtoms = Number.parseInt(counts.slice(0, 3), 10);
  let nBonds = Number.parseInt(counts.slice(3, 6), 10);
  if (!Number.isFinite(nAtoms) || !Number.isFinite(nBonds)) {
    const tok = counts.trim().split(/\s+/);
    nAtoms = Number.parseInt(tok[0], 10);
    nBonds = Number.parseInt(tok[1], 10);
  }
  if (!Number.isFinite(nAtoms) || !Number.isFinite(nBonds)) {
    throw new FileParseError(`第 ${offset + 4} 行应为计数行（原子数、键数），实际是“${preview(counts)}”。`, offset + 4);
  }
  const atoms: MolAtom[] = [];
  const coords: Vec3[] = [];
  for (let k = 0; k < nAtoms; k++) {
    const ln = 4 + k;
    const line = lines[ln];
    if (line === undefined) throw new FileParseError(`声明了 ${nAtoms} 个原子，但文件在第 ${offset + ln + 1} 行提前结束。`);
    let x = parseNumber(line.slice(0, 10));
    let y = parseNumber(line.slice(10, 20));
    let z = parseNumber(line.slice(20, 30));
    let sym = line.slice(31, 34).trim();
    let chgCode = Number.parseInt(line.slice(36, 39), 10);
    if (![x, y, z].every(Number.isFinite) || !sym) {
      const tok = line.trim().split(/\s+/);
      [x, y, z] = tok.slice(0, 3).map(parseNumber);
      sym = tok[3] ?? '';
      chgCode = Number.parseInt(tok[5] ?? '0', 10);
    }
    if (![x, y, z].every(Number.isFinite)) {
      throw new FileParseError(`第 ${offset + ln + 1} 行：原子坐标不是有效数字。`, offset + ln + 1);
    }
    const element = sym === 'D' || sym === 'T' ? 'H' : normalizeElementSymbol(sym);
    if (!element || !/^[A-Z][a-z]?$/.test(sym === 'D' || sym === 'T' ? 'H' : sym)) {
      throw new FileParseError(`第 ${offset + ln + 1} 行：不支持的原子“${preview(sym)}”（不支持查询原子或 R 基团）。`, offset + ln + 1);
    }
    atoms.push({
      element,
      charge: V2000_CHARGE[chgCode] ?? 0,
      radical: chgCode === 4 ? 1 : 0,
    });
    coords.push([x, y, z]);
  }
  const bonds: ParsedBond[] = [];
  for (let k = 0; k < nBonds; k++) {
    const ln = 4 + nAtoms + k;
    const line = lines[ln];
    if (line === undefined) throw new FileParseError(`声明了 ${nBonds} 根键，但文件在第 ${offset + ln + 1} 行提前结束。`);
    let a = Number.parseInt(line.slice(0, 3), 10);
    let b = Number.parseInt(line.slice(3, 6), 10);
    let type = Number.parseInt(line.slice(6, 9), 10);
    if (![a, b, type].every(Number.isFinite)) {
      const tok = line.trim().split(/\s+/);
      [a, b, type] = tok.slice(0, 3).map((t) => Number.parseInt(t, 10));
    }
    if (![a, b].every((v) => Number.isFinite(v) && v >= 1 && v <= nAtoms)) {
      throw new FileParseError(`第 ${offset + ln + 1} 行：键连接的原子编号超出范围。`, offset + ln + 1);
    }
    bonds.push({ a: a - 1, b: b - 1, order: bondOrderOf(type) });
  }
  // 属性块：M  CHG / M  RAD 一旦出现，就取代原子行里的电荷与自由基
  let hasChargeInfo = atoms.some((a) => a.charge !== 0);
  let propsSeen = false;
  for (let ln = 4 + nAtoms + nBonds; ln < lines.length; ln++) {
    const line = lines[ln];
    if (line.startsWith('M  END')) break;
    const isChg = line.startsWith('M  CHG');
    const isRad = line.startsWith('M  RAD');
    if (!isChg && !isRad) continue;
    if (!propsSeen) {
      atoms.forEach((a) => {
        a.charge = 0;
        a.radical = 0;
      });
      propsSeen = true;
    }
    const tok = line.slice(6).trim().split(/\s+/).map((t) => Number.parseInt(t, 10));
    const count = tok[0];
    for (let p = 0; p < count; p++) {
      const idx = tok[1 + p * 2] - 1;
      const val = tok[2 + p * 2];
      if (!atoms[idx] || !Number.isFinite(val)) continue;
      if (isChg) atoms[idx].charge = val;
      else atoms[idx].radical = radicalElectrons(val);
    }
    if (isChg) hasChargeInfo = true;
  }
  return finishStructure(name, dimCode, atoms, coords, bonds, hasChargeInfo || propsSeen);
}

/** V3000 行可用末尾的 “-” 续行，这里先合并。 */
function v30Lines(lines: string[]): string[] {
  const out: string[] = [];
  let pending = '';
  for (const line of lines) {
    if (!line.startsWith('M  V30 ')) continue;
    const body = line.slice(7);
    if (body.endsWith('-')) {
      pending += body.slice(0, -1);
    } else {
      out.push((pending + body).trim());
      pending = '';
    }
  }
  return out;
}

function parseV3000(lines: string[]): ParsedStructure {
  const name = lines[0] ?? '';
  const dimCode = (lines[1] ?? '').slice(20, 22).toUpperCase();
  const body = v30Lines(lines);
  const atoms: MolAtom[] = [];
  const coords: Vec3[] = [];
  const bonds: ParsedBond[] = [];
  const idToIndex = new Map<number, number>();
  let block = '';
  let hasChargeInfo = false;
  for (const line of body) {
    if (line.startsWith('BEGIN ')) {
      block = line.slice(6).trim().toUpperCase();
      continue;
    }
    if (line.startsWith('END ')) {
      block = '';
      continue;
    }
    const tok = line.split(/\s+/);
    if (block === 'ATOM') {
      const id = Number.parseInt(tok[0], 10);
      const sym = tok[1];
      const element = sym === 'D' || sym === 'T' ? 'H' : normalizeElementSymbol(sym);
      const xyz = tok.slice(2, 5).map(parseNumber);
      if (!element || !/^[A-Z][a-z]?$/.test(sym === 'D' || sym === 'T' ? 'H' : sym)) {
        throw new FileParseError(`V3000 原子块：不支持的原子“${preview(sym ?? '')}”。`);
      }
      if (!xyz.every(Number.isFinite)) throw new FileParseError('V3000 原子块：坐标不是有效数字。');
      let charge = 0;
      let radical = 0;
      for (const t of tok.slice(6)) {
        const [k, v] = t.split('=');
        if (k === 'CHG') {
          charge = Number.parseInt(v, 10) || 0;
          hasChargeInfo = true;
        } else if (k === 'RAD') {
          radical = radicalElectrons(Number.parseInt(v, 10));
        }
      }
      idToIndex.set(id, atoms.length);
      atoms.push({ element, charge, radical });
      coords.push([xyz[0], xyz[1], xyz[2]]);
    } else if (block === 'BOND') {
      const type = Number.parseInt(tok[1], 10);
      const a = idToIndex.get(Number.parseInt(tok[2], 10));
      const b = idToIndex.get(Number.parseInt(tok[3], 10));
      if (a === undefined || b === undefined) throw new FileParseError('V3000 键块：键连接的原子编号不存在。');
      bonds.push({ a, b, order: bondOrderOf(type) });
    }
  }
  if (atoms.length === 0) throw new FileParseError('V3000 文件里没有原子。');
  return finishStructure(name, dimCode, atoms, coords, bonds, hasChargeInfo);
}

/** 解析一个 Molfile 记录；offset 是它在整个文件中的起始行号（从 0 开始），用于报错。 */
export function parseMolfileRecord(lines: string[], offset = 0): ParsedStructure {
  const counts = lines[3] ?? '';
  if (counts.includes('V3000')) return parseV3000(lines);
  if (lines.length < 4) throw new FileParseError('文件太短，不是完整的 Molfile（至少需要 3 行头部和 1 行计数行）。');
  return parseV2000(lines, offset);
}

export function parseSdf(text: string): ParseOutput {
  const lines = splitLines(text);
  const records: Array<{ start: number; lines: string[] }> = [];
  let start = 0;
  for (let i = 0; i <= lines.length; i++) {
    if (i === lines.length || lines[i].startsWith('$$$$')) {
      const rec = lines.slice(start, i);
      if (rec.some((l) => l.trim() !== '')) records.push({ start, lines: rec });
      start = i + 1;
    }
  }
  if (records.length === 0) throw new FileParseError('文件是空的。');
  const structures = records.map((r) => parseMolfileRecord(r.lines, r.start));
  return { format: 'sdf', structures, warnings: [] };
}

/* ------------------------------------------------------------------ */
/* 写出：V2000 Molfile（给 3Dmol.js、OpenChemLib、Ketcher 使用）       */
/* ------------------------------------------------------------------ */

export interface MolfileSource {
  name?: string;
  atoms: readonly MolAtom[];
  bonds: readonly MolBond[];
  coords: readonly Vec3[];
}

const pad = (v: number | string, w: number) => String(v).padStart(w, ' ');
const fx = (v: number) => pad((Math.abs(v) < 5e-5 ? 0 : v).toFixed(4), 10);

function propertyLines(tag: 'CHG' | 'RAD', entries: Array<[number, number]>): string[] {
  const out: string[] = [];
  for (let i = 0; i < entries.length; i += 8) {
    const chunk = entries.slice(i, i + 8);
    out.push(`M  ${tag}${pad(chunk.length, 3)}${chunk.map(([a, v]) => ` ${pad(a + 1, 3)} ${pad(v, 3)}`).join('')}`);
  }
  return out;
}

export function writeMolfile(mol: MolfileSource, dim: '2D' | '3D' = '3D'): string {
  const lines: string[] = [];
  lines.push((mol.name ?? '').replace(/[\r\n]/g, ' ').slice(0, 80));
  lines.push(`  QCMS    0000000000${dim}`);
  lines.push('');
  lines.push(`${pad(mol.atoms.length, 3)}${pad(mol.bonds.length, 3)}  0  0  0  0  0  0  0  0999 V2000`);
  mol.atoms.forEach((a, i) => {
    const [x, y, z] = mol.coords[i] ?? [0, 0, 0];
    lines.push(`${fx(x)}${fx(y)}${fx(z)} ${a.element.padEnd(3, ' ')} 0  0  0  0  0  0  0  0  0  0  0  0`);
  });
  mol.bonds.forEach((b) => {
    lines.push(`${pad(b.a + 1, 3)}${pad(b.b + 1, 3)}${pad(b.order, 3)}  0  0  0  0`);
  });
  const charges = mol.atoms.map((a, i) => [i, a.charge] as [number, number]).filter(([, c]) => c !== 0);
  const radicals = mol.atoms
    .map((a, i) => [i, a.radical === 1 ? 2 : a.radical >= 2 ? 3 : 0] as [number, number])
    .filter(([, r]) => r !== 0);
  lines.push(...propertyLines('CHG', charges), ...propertyLines('RAD', radicals));
  lines.push('M  END');
  return `${lines.join('\n')}\n`;
}

export function writeSdf(mol: MolfileSource): string {
  return `${writeMolfile(mol, '3D')}$$$$\n`;
}
