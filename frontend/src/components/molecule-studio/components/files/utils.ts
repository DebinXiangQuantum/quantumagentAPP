/**
 * 文件工作流的纯解析、异步结构准备和下载序列化。
 * 不修改 store；父组件拥有替换确认、异步过期保护和多帧的后续选择权。
 * 坐标单位 Å；3D 原文件坐标保留原始精度，V2000 导出沿用原仓四位小数写出器。
 */
import { buildMolecule } from '../../chem/build';
import { getChemService } from '../../chem/chemService';
import { atomicNumber, defaultMultiplicity, electronCount, type MoleculeData } from '../../chem/model';
import {
  MAX_FILE_BYTES,
  parseStructureFile,
  writeMolfile,
  writeSdf,
  type FileFormat,
  type ParsedStructure,
} from '../../chem/parsers';
import type { BoardHandoff, BoardSnapshot } from '../../store/appStore';

export type StructureFile = { name: string; format: FileFormat; structures: ParsedStructure[]; warnings: string[] };
export type ExportFormat = 'xyz' | 'mol' | 'sdf' | 'qcl';
export interface DownloadFile {
  name: string;
  content: string;
  mime: string;
}

/** 拒绝空结构、非有限坐标或无效原子；文件解析与下载共用此边界。 */
function validateStructure(structure: Pick<ParsedStructure, 'atoms' | 'coords'>): void {
  if (!structure.atoms.length) throw new Error('结构中没有原子。');
  if (
    structure.coords.length !== structure.atoms.length ||
    structure.coords.some((c) => c.length !== 3 || !c.every(Number.isFinite))
  ) {
    throw new Error('原子与坐标不匹配，或坐标不是有限数值。');
  }
  for (const atom of structure.atoms) {
    atomicNumber(atom.element);
    if (!Number.isInteger(atom.charge) || !Number.isInteger(atom.radical) || atom.radical < 0)
      throw new Error('原子的电荷或自由基信息无效。');
  }
}

/** 解析支持的结构文件，限制 UTF-8 字节数；失败时抛出中文错误且不产生部分结果。 */
export function parseStudioFile(name: string, text: string): StructureFile {
  if (new TextEncoder().encode(text).byteLength > MAX_FILE_BYTES) throw new Error('文件超过 1 MB 上限。');
  const result = parseStructureFile(name, text);
  if (!result.structures.length) throw new Error('文件中没有可导入的结构。');
  result.structures.forEach(validateStructure);
  return { name, ...result };
}

/** V2000 固定列格式边界；宁可阻止下载，也不输出原子编号或坐标溢出的坏文件。 */
function validateMolfileSize(molecule: MoleculeData): void {
  if (
    molecule.atoms.length > 999 ||
    molecule.bonds.length > 999 ||
    molecule.coords.some((c) => c.some((v) => v.toFixed(4).length > 10))
  ) {
    throw new Error('当前结构超出 MOL / SDF V2000 写出范围（最多 999 个原子 / 键）。');
  }
}

/** 生成可编辑 2D；只有二维输入才生成三维。生成失败时抛错，禁止把二维冒充三维。 */
export async function prepareStructure(
  file: StructureFile,
  index: number,
  reference?: MoleculeData,
): Promise<Omit<BoardHandoff, 'nonce'>> {
  if (!Number.isInteger(index) || index < 0 || index >= file.structures.length)
    throw new Error('结构 / 帧编号超出范围。');
  const structure = file.structures[index];
  validateStructure(structure);
  if (
    reference &&
    (structure.is2D ||
      reference.atoms.length !== structure.atoms.length ||
      reference.atoms.some((a, i) => a.element !== structure.atoms[i].element))
  ) {
    throw new Error('结果坐标与引用的 QCL 分子不匹配。');
  }
  // 键长扫描可跨越推断成键的距离阈值；只有输出明确指定拓扑时才绑定它。
  const original = reference
    ? { ...reference, coords: structure.coords }
    : buildMolecule(structure, { sourceLabel: file.name });
  validateMolfileSize(original);
  const service = getChemService();
  let molecule = { ...original, warnings: [...file.warnings, ...original.warnings] };
  if (structure.is2D) {
    const generated = await service.generate3D(writeMolfile(original, '2D'));
    if (!generated) throw new Error('无法由此二维结构生成 3D，请检查结构或改用三维文件。');
    const unpaired = generated.molecule.atoms.reduce((sum, atom) => sum + atom.radical, 0);
    molecule = {
      ...molecule,
      atoms: generated.molecule.atoms,
      bonds: generated.molecule.bonds,
      coords: generated.molecule.coords,
      multiplicity:
        unpaired > 0
          ? unpaired + 1
          : defaultMultiplicity(electronCount(generated.molecule.atoms, original.totalCharge)),
      geometryGenerated: true,
      warnings: [...molecule.warnings, '已由二维文件自动生成 3D 坐标。', ...generated.warnings],
    };
  }
  validateStructure(molecule);
  validateMolfileSize(molecule);
  // to2D 接收序列化副本；绝不把它的二维坐标写回 molecule。
  const two = await service.to2D(writeMolfile(molecule));
  if (!two.molfile.trim() || !two.idcode.trim()) throw new Error('未能生成可编辑的二维结构。');
  return {
    molecule,
    molfile2d: two.molfile,
    idcode: two.idcode,
    label:
      file.structures.length > 1
        ? `${file.name} · ${index + 1}/${file.structures.length} ${structure.name}`.trim()
        : file.name,
  };
}

/** 安全的单层文件名，避免原始 label 中路径、控制字符及重复扩展名。 */
function exportName(label: string, extension: string): string {
  const stem = label
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\.(xyz|mol|sdf|py)$/i, '')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 100);
  return `${stem || 'molecule'}.${extension}`;
}

/** 检查画板结构；不接受尚未生成或已损坏的坐标、键和电荷状态。 */
function validateSnapshot(current: BoardSnapshot | null): MoleculeData {
  if (!current) throw new Error('画板中没有可下载的分子。');
  const molecule = current.molecule;
  validateStructure(molecule);
  if (!Number.isInteger(molecule.totalCharge) || !Number.isInteger(molecule.multiplicity) || molecule.multiplicity < 1)
    throw new Error('总电荷或自旋多重度无效。');
  if (
    molecule.bonds.some(
      (b) =>
        !Number.isInteger(b.a) ||
        !Number.isInteger(b.b) ||
        b.a < 0 ||
        b.b < 0 ||
        b.a >= molecule.atoms.length ||
        b.b >= molecule.atoms.length ||
        b.a === b.b ||
        ![1, 2, 3].includes(b.order),
    )
  )
    throw new Error('化学键连接无效。');
  return molecule;
}

/** 纯序列化：结构状态无效时抛错；QCL 为原始代码下载，不执行代码。 */
export function createExport(format: ExportFormat, current: BoardSnapshot | null, code: string): DownloadFile {
  if (format === 'qcl') {
    if (!code.trim()) throw new Error('没有可下载的 QCL 代码。');
    return { name: exportName(current?.label || 'molecule', 'py'), content: code, mime: 'text/x-python;charset=utf-8' };
  }
  const molecule = validateSnapshot(current);
  const name = exportName(current!.label || molecule.name, format);
  if (format === 'xyz') {
    const comment = `${molecule.name.replace(/[\r\n]/g, ' ')} charge=${molecule.totalCharge} multiplicity=${molecule.multiplicity}`;
    return {
      name,
      mime: 'chemical/x-xyz;charset=utf-8',
      content: `${molecule.atoms.length}\n${comment}\n${molecule.atoms.map((atom, i) => `${atom.element} ${molecule.coords[i].join(' ')}`).join('\n')}\n`,
    };
  }
  if (format === 'mol') {
    if (!current!.molfile2d?.trim()) throw new Error('可编辑的二维结构尚未就绪。');
    const parsed = parseStudioFile('board.mol', current!.molfile2d);
    if (parsed.structures.length !== 1 || !parsed.structures[0].is2D) throw new Error('当前 MOL 不是单个二维结构。');
    return { name, content: current!.molfile2d, mime: 'chemical/x-mdl-molfile;charset=utf-8' };
  }
  validateMolfileSize(molecule);
  return { name, content: writeSdf(molecule), mime: 'chemical/x-mdl-sdfile;charset=utf-8' };
}

/** 触发本地下载；延迟释放 URL，确保浏览器已接收下载请求。 */
export function downloadFile(file: DownloadFile): void {
  const url = URL.createObjectURL(new Blob([file.content], { type: file.mime }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.name;
  anchor.hidden = true;
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
