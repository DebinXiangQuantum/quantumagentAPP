import { parseSdf } from './molfile';
import { parseMol2 } from './mol2';
import { parsePdb } from './pdb';
import { FileParseError, FORMAT_LABELS, splitLines, type FileFormat, type ParseOutput } from './types';
import { parseXyz } from './xyz';

export * from './types';
export { parseXyz } from './xyz';
export { parsePdb } from './pdb';
export { parseMol2 } from './mol2';
export { parseSdf, parseMolfileRecord, writeMolfile, writeSdf } from './molfile';

/** 第一阶段支持的扩展名。 */
export const SUPPORTED_EXTENSIONS = ['.xyz', '.pdb', '.mol2', '.sdf', '.mol'] as const;
/** 上传文件大小上限（默认 1 MB）。 */
export const MAX_FILE_BYTES = 1024 * 1024;

const EXTENSION_FORMATS: Record<string, FileFormat> = {
  '.xyz': 'xyz',
  '.pdb': 'pdb',
  '.ent': 'pdb',
  '.mol2': 'mol2',
  '.sdf': 'sdf',
  '.sd': 'sdf',
  '.mol': 'sdf',
};

export function extensionOf(fileName: string): string {
  const m = /\.[^./\\]+$/.exec(fileName.trim());
  return m ? m[0].toLowerCase() : '';
}

export function formatFromFileName(fileName: string): FileFormat | null {
  return EXTENSION_FORMATS[extensionOf(fileName)] ?? null;
}

/** 根据内容粗略判断格式，用于发现“扩展名与内容不符”。 */
export function sniffFormat(text: string): FileFormat | null {
  if (/^@<TRIPOS>/im.test(text)) return 'mol2';
  if (/^(ATOM  |HETATM)/m.test(text)) return 'pdb';
  const lines = splitLines(text);
  if (/V[23]000/.test(lines[3] ?? '') || /^M {2}END/m.test(text)) return 'sdf';
  const first = lines.find((l) => l.trim() !== '');
  if (first && /^\s*\d+\s*$/.test(first)) return 'xyz';
  return null;
}

const PARSERS: Record<FileFormat, (text: string) => ParseOutput> = {
  xyz: parseXyz,
  pdb: parsePdb,
  mol2: parseMol2,
  sdf: parseSdf,
};

/** 解析上传的结构文件；失败时抛出带中文说明的 FileParseError。 */
export function parseStructureFile(fileName: string, text: string): ParseOutput {
  const ext = extensionOf(fileName);
  const format = formatFromFileName(fileName);
  if (!format) {
    throw new FileParseError(
      `不支持的文件格式${ext ? `“${ext}”` : ''}。支持 ${SUPPORTED_EXTENSIONS.join('、')}。`,
    );
  }
  if (text.trim() === '') throw new FileParseError('文件是空的。');
  const sniffed = sniffFormat(text);
  if (sniffed !== format) {
    const hint = sniffed ? `内容更像 ${FORMAT_LABELS[sniffed]} 文件。` : '无法识别文件内容。';
    throw new FileParseError(`扩展名是“${ext}”，但内容不是 ${FORMAT_LABELS[format]} 格式：${hint}`);
  }
  return PARSERS[format](text);
}
