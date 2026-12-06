import { getElement, normalizeElementSymbol } from '../elements';
import type { MolAtom, Vec3 } from '../model';
import {
  FileParseError,
  parseNumber,
  splitLines,
  type ParseOutput,
  type ParsedBond,
  type ParsedStructure,
} from './types';

interface PdbModel {
  atoms: MolAtom[];
  coords: Vec3[];
  serials: number[];
  hasCharge: boolean;
}

function newModel(): PdbModel {
  return { atoms: [], coords: [], serials: [], hasCharge: false };
}

/** PDB 规范：元素在 77–78 列；缺失时从原子名（13–16 列）推断，第 13 列为空格表示单字母元素。 */
function elementOf(line: string): string | undefined {
  const col = line.slice(76, 78).trim();
  if (col) return normalizeElementSymbol(col);
  const name = line.slice(12, 16);
  const c0 = name.charAt(0);
  const c1 = name.charAt(1);
  if (/[A-Za-z]/.test(c0) && /[A-Za-z]/.test(c1)) {
    const two = c0.toUpperCase() + c1.toLowerCase();
    if (getElement(two)) return two;
  }
  if (/[A-Za-z]/.test(c0)) return normalizeElementSymbol(c0);
  return normalizeElementSymbol(name.trim());
}

/** 79–80 列的电荷，如 "1+"、"2-"。 */
function chargeOf(line: string): number | undefined {
  const raw = line.slice(78, 80).trim();
  if (!raw) return undefined;
  const m = raw.match(/^(\d)([+-])$/) ?? raw.match(/^([+-])(\d)$/);
  if (!m) return undefined;
  const digit = Number(/\d/.exec(raw)![0]);
  return raw.includes('-') ? -digit : digit;
}

export function parsePdb(text: string): ParseOutput {
  const lines = splitLines(text);
  const models: PdbModel[] = [];
  let current = newModel();
  const conect = new Map<number, Set<number>>();
  const warnings: string[] = [];
  let skippedAltLoc = 0;
  let name = '';

  const finish = () => {
    if (current.atoms.length > 0) models.push(current);
    current = newModel();
  };

  lines.forEach((line, idx) => {
    const rec = line.slice(0, 6).trim().toUpperCase();
    if (rec === 'MODEL') {
      finish();
    } else if (rec === 'ENDMDL') {
      finish();
    } else if ((rec === 'COMPND' || rec === 'TITLE') && !name) {
      name = line.slice(10).replace(/^\s*(MOLECULE:)?/i, '').trim().replace(/;$/, '');
    } else if (rec === 'ATOM' || rec === 'HETATM') {
      const altLoc = line.charAt(16);
      if (altLoc !== ' ' && altLoc !== '' && altLoc !== 'A') {
        skippedAltLoc++;
        return;
      }
      const serial = Number.parseInt(line.slice(6, 11), 10);
      const x = parseNumber(line.slice(30, 38));
      const y = parseNumber(line.slice(38, 46));
      const z = parseNumber(line.slice(46, 54));
      if (![x, y, z].every(Number.isFinite)) {
        throw new FileParseError(`第 ${idx + 1} 行：坐标不是有效数字（PDB 坐标应位于第 31–54 列）。`, idx + 1);
      }
      const element = elementOf(line);
      if (!element) {
        throw new FileParseError(`第 ${idx + 1} 行：无法识别原子的元素。`, idx + 1);
      }
      const charge = chargeOf(line);
      if (charge !== undefined) current.hasCharge = true;
      current.atoms.push({ element, charge: charge ?? 0, radical: 0 });
      current.coords.push([x, y, z]);
      current.serials.push(Number.isFinite(serial) ? serial : current.atoms.length);
    } else if (rec === 'CONECT') {
      // 规范是每 5 列一个编号；也兼容用空格分隔的自由格式
      const tokens = line.slice(6).trim().split(/\s+/);
      const fields: number[] = [];
      if (tokens.every((t) => /^\d{1,5}$/.test(t))) {
        tokens.forEach((t) => fields.push(Number(t)));
      } else {
        for (let start = 6; start + 5 <= Math.max(line.length, 11); start += 5) {
          const v = Number.parseInt(line.slice(start, start + 5), 10);
          if (Number.isFinite(v)) fields.push(v);
        }
      }
      const [from, ...to] = fields;
      if (from === undefined) return;
      const set = conect.get(from) ?? new Set<number>();
      to.forEach((t) => set.add(t));
      conect.set(from, set);
    }
  });
  finish();

  if (models.length === 0) throw new FileParseError('文件里没有 ATOM 或 HETATM 原子记录。');
  if (skippedAltLoc > 0) warnings.push(`已忽略 ${skippedAltLoc} 条备选构象（altLoc）原子记录，只保留第一套。`);

  const structures: ParsedStructure[] = models.map((m, k) => {
    const index = new Map<number, number>();
    m.serials.forEach((s, i) => index.set(s, i));
    const seen = new Set<string>();
    const bonds: ParsedBond[] = [];
    conect.forEach((targets, from) => {
      const a = index.get(from);
      if (a === undefined) return;
      targets.forEach((t) => {
        const b = index.get(t);
        if (b === undefined || b === a) return;
        const key = a < b ? `${a}-${b}` : `${b}-${a}`;
        if (seen.has(key)) return;
        seen.add(key);
        bonds.push({ a: Math.min(a, b), b: Math.max(a, b), order: 'unknown' });
      });
    });
    return {
      name: models.length > 1 ? `${name || 'PDB'} · 模型 ${k + 1}` : name,
      atoms: m.atoms,
      coords: m.coords,
      bonds: bonds.length > 0 ? bonds : null,
      hasChargeInfo: m.hasCharge,
      is2D: false,
    };
  });
  return { format: 'pdb', structures, warnings };
}
