import { normalizeElementSymbol } from '../elements';
import type { MolAtom, Vec3 } from '../model';
import { FileParseError, parseNumber, preview, splitLines, type ParseOutput, type ParsedStructure } from './types';

/**
 * XYZ：第 1 行原子数，第 2 行注释，随后每行“元素 x y z”（Å）。
 * 多个分子（多帧）依次连写。
 */
export function parseXyz(text: string): ParseOutput {
  const lines = splitLines(text);
  const structures: ParsedStructure[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].trim() === '') {
      i++;
      continue;
    }
    const countText = lines[i].trim().split(/\s+/)[0];
    if (!/^\d+$/.test(countText)) {
      throw new FileParseError(`第 ${i + 1} 行应为原子数（正整数），实际是“${preview(lines[i])}”。`, i + 1);
    }
    const count = Number(countText);
    if (count <= 0) throw new FileParseError(`第 ${i + 1} 行的原子数必须大于 0。`, i + 1);
    const comment = lines[i + 1] ?? '';
    const atoms: MolAtom[] = [];
    const coords: Vec3[] = [];
    for (let k = 0; k < count; k++) {
      const ln = i + 2 + k;
      const raw = lines[ln];
      if (raw === undefined || raw.trim() === '') {
        throw new FileParseError(
          `第 ${structures.length + 1} 个分子声明了 ${count} 个原子，但只读到 ${k} 个。`,
          ln + 1,
        );
      }
      const tok = raw.trim().split(/\s+/);
      if (tok.length < 4) {
        throw new FileParseError(`第 ${ln + 1} 行应包含元素和 x、y、z 三个坐标。`, ln + 1);
      }
      const element = normalizeElementSymbol(tok[0]);
      if (!element) throw new FileParseError(`第 ${ln + 1} 行：无法识别的元素“${preview(tok[0])}”。`, ln + 1);
      const xyz = tok.slice(1, 4).map(parseNumber);
      if (xyz.some((v) => !Number.isFinite(v))) {
        throw new FileParseError(`第 ${ln + 1} 行：坐标不是有效数字。`, ln + 1);
      }
      atoms.push({ element, charge: 0, radical: 0 });
      coords.push([xyz[0], xyz[1], xyz[2]]);
    }
    structures.push({
      name: comment.trim(),
      atoms,
      coords,
      bonds: null,
      hasChargeInfo: false,
      is2D: false,
    });
    i += 2 + count;
  }
  if (structures.length === 0) throw new FileParseError('文件是空的。');
  return { format: 'xyz', structures, warnings: [] };
}
