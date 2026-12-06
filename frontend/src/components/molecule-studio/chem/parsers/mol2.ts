import { normalizeElementSymbol } from '../elements';
import type { MolAtom, Vec3 } from '../model';
import {
  FileParseError,
  parseNumber,
  splitLines,
  type ParseOutput,
  type ParsedBond,
  type ParsedBondOrder,
  type ParsedStructure,
} from './types';

const SECTION_RE = /^@<TRIPOS>(\w+)/i;

/**
 * Tripos MOL2：@<TRIPOS>MOLECULE / ATOM / BOND 三段。
 * 元素取自原子类型（C.ar → C）；部分电荷之和四舍五入后作为建议总电荷。
 */
export function parseMol2(text: string): ParseOutput {
  const lines = splitLines(text);
  const blocks: Array<{ start: number; lines: string[] }> = [];
  lines.forEach((line, idx) => {
    if (/^@<TRIPOS>MOLECULE/i.test(line.trim())) blocks.push({ start: idx, lines: [] });
    else if (blocks.length > 0) blocks[blocks.length - 1].lines.push(line);
  });
  if (blocks.length === 0) throw new FileParseError('文件里没有 @<TRIPOS>MOLECULE 段。');

  const warnings: string[] = [];
  const structures: ParsedStructure[] = blocks.map((block, k) => parseBlock(block, k, warnings));
  return { format: 'mol2', structures, warnings };
}

function parseBlock(
  block: { start: number; lines: string[] },
  k: number,
  warnings: string[],
): ParsedStructure {
  let section = 'MOLECULE';
  const header: string[] = [];
  const atoms: MolAtom[] = [];
  const coords: Vec3[] = [];
  const idToIndex = new Map<string, number>();
  const bonds: ParsedBond[] = [];
  let partialSum = 0;
  let partialCount = 0;
  let skipped = 0;

  block.lines.forEach((line, offset) => {
    const lineNo = block.start + offset + 2;
    const trimmed = line.trim();
    const sec = SECTION_RE.exec(trimmed);
    if (sec) {
      section = sec[1].toUpperCase();
      return;
    }
    if (!trimmed || trimmed.startsWith('#')) return;
    if (section === 'MOLECULE') {
      header.push(line);
    } else if (section === 'ATOM') {
      const tok = trimmed.split(/\s+/);
      if (tok.length < 6) throw new FileParseError(`第 ${lineNo} 行：原子记录应包含编号、名称、x、y、z、类型。`, lineNo);
      const type = tok[5];
      if (/^(LP|Du)/i.test(type)) {
        skipped++;
        return;
      }
      const element = normalizeElementSymbol(type);
      if (!element) throw new FileParseError(`第 ${lineNo} 行：无法识别的原子类型“${type}”。`, lineNo);
      const xyz = tok.slice(2, 5).map(parseNumber);
      if (xyz.some((v) => !Number.isFinite(v))) throw new FileParseError(`第 ${lineNo} 行：坐标不是有效数字。`, lineNo);
      idToIndex.set(tok[0], atoms.length);
      atoms.push({ element, charge: 0, radical: 0 });
      coords.push([xyz[0], xyz[1], xyz[2]]);
      const q = parseNumber(tok[8]);
      if (Number.isFinite(q)) {
        partialSum += q;
        partialCount++;
      }
    } else if (section === 'BOND') {
      const tok = trimmed.split(/\s+/);
      if (tok.length < 4) throw new FileParseError(`第 ${lineNo} 行：键记录应包含编号、两个原子编号和键型。`, lineNo);
      const a = idToIndex.get(tok[1]);
      const b = idToIndex.get(tok[2]);
      if (a === undefined || b === undefined) return; // 连到被跳过的孤对电子/虚原子
      const type = tok[3].toLowerCase();
      if (type === 'nc') return;
      const order: ParsedBondOrder =
        type === '1' || type === 'am' ? 1
          : type === '2' ? 2
            : type === '3' ? 3
              : type === 'ar' ? 'aromatic'
                : 'unknown';
      bonds.push({ a, b, order });
    }
  });

  if (atoms.length === 0) throw new FileParseError(`第 ${k + 1} 个分子没有原子记录（@<TRIPOS>ATOM 段为空）。`);
  if (skipped > 0) warnings.push(`已忽略 ${skipped} 个孤对电子或虚原子（LP / Du）。`);
  const declared = Number.parseInt((header[1] ?? '').trim().split(/\s+/)[0] ?? '', 10);
  if (Number.isFinite(declared) && declared !== atoms.length + skipped) {
    warnings.push(`第 ${k + 1} 个分子声明 ${declared} 个原子，实际读到 ${atoms.length + skipped} 个。`);
  }
  return {
    name: (header[0] ?? '').trim(),
    atoms,
    coords,
    bonds,
    hasChargeInfo: false,
    suggestedTotalCharge: partialCount === atoms.length ? Math.round(partialSum) : undefined,
    is2D: false,
  };
}
