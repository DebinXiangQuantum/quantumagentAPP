/** 文件解析、坐标保留与下载边界的离线回归测试。 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { parseStudioFile, prepareStructure, createExport } from './utils';
import { parseStructureFile, writeMolfile } from '../../chem/parsers';
import type { MoleculeData } from '../../chem/model';
import { getChemService } from '../../chem/chemService';

vi.mock('../../chem/chemService', () => ({ getChemService: vi.fn() }));
const xyz = '2\nnitrogen\nN 0 0 0.123456789\nN 0 0 1.223456789\n';
const molecule: MoleculeData = {
  name: 'N2',
  atoms: [
    { element: 'N', charge: 0, radical: 0 },
    { element: 'N', charge: 0, radical: 0 },
  ],
  bonds: [{ a: 0, b: 1, order: 3 }],
  coords: [
    [0, 0, 0],
    [1.1, 0, 0],
  ],
  totalCharge: 0,
  multiplicity: 1,
  source: { kind: 'file', label: 'N2' },
  bondsPerceived: false,
  geometryGenerated: false,
  warnings: [],
};
const two = writeMolfile(molecule, '2D');
const service = {
  to2D: vi.fn(async () => ({ molfile: two, idcode: 'nitrogen', svg: '<svg />' })),
  generate3D: vi.fn(async () => ({ molecule, warnings: [] })),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getChemService).mockReturnValue(service as unknown as ReturnType<typeof getChemService>);
});

describe('parseStudioFile', () => {
  it('keeps all frames and the original precision', () => {
    const file = parseStudioFile('scan.xyz', xyz + xyz);
    expect(file.structures).toHaveLength(2);
    expect(file.structures[0].coords[0][2]).toBe(0.123456789);
  });
  it.each([
    ['bad.py', xyz],
    ['bad.xyz', ''],
    ['bad.xyz', '1\nbad\nC NaN 0 0'],
    ['large.xyz', ' '.repeat(1024 * 1024 + 1)],
  ])('rejects invalid input %s', (name, text) => {
    expect(() => parseStudioFile(name, text)).toThrow();
  });
  it('rejects empty molecules accepted by a permissive format parser', () => {
    expect(() =>
      parseStudioFile('empty.mol', writeMolfile({ ...molecule, atoms: [], bonds: [], coords: [] })),
    ).toThrow();
  });
});

describe('prepareStructure', () => {
  it('preserves precise supplied 3D while producing editable 2D', async () => {
    const file = parseStudioFile('n.xyz', xyz);
    const handoff = await prepareStructure(file, 0);
    expect(handoff.molecule.coords).toEqual(file.structures[0].coords);
    expect(handoff.molfile2d).toBe(two);
    expect(handoff.idcode).toBe('nitrogen');
    expect(service.generate3D).not.toHaveBeenCalled();
  });
  it('generates 3D for a 2D input and labels its provenance', async () => {
    const handoff = await prepareStructure(parseStudioFile('n.mol', two), 0);
    expect(service.generate3D).toHaveBeenCalledOnce();
    expect(handoff.molecule.geometryGenerated).toBe(true);
    expect(handoff.molecule.coords).toEqual(molecule.coords);
    expect(handoff.molecule.warnings.join('')).toContain('生成');
  });
  it('rejects out-of-range frame before invoking chemistry', async () => {
    await expect(prepareStructure(parseStudioFile('n.xyz', xyz), -1)).rejects.toThrow();
    expect(getChemService).not.toHaveBeenCalled();
  });
  it('fails closed if 3D generation fails', async () => {
    service.generate3D.mockResolvedValueOnce(null as never);
    await expect(prepareStructure(parseStudioFile('n.mol', two), 0)).rejects.toThrow('3D');
    expect(service.to2D).not.toHaveBeenCalled();
  });
  it('uses the real offline 2D conversion without changing source 3D', async () => {
    const actual = await vi.importActual<typeof import('../../chem/chemService')>('../../chem/chemService');
    vi.mocked(getChemService).mockReturnValueOnce(actual.getChemService());
    const handoff = await prepareStructure(parseStudioFile('n.xyz', xyz), 0);
    expect(handoff.molecule.coords[0][2]).toBe(0.123456789);
    expect(parseStructureFile('out.mol', handoff.molfile2d).structures[0].is2D).toBe(true);
    expect(
      createExport('mol', { molecule: handoff.molecule, molfile2d: handoff.molfile2d, label: 'n' }, '').content,
    ).toBe(handoff.molfile2d);
  });
});

describe('createExport', () => {
  const snapshot = { molecule, molfile2d: two, label: '../N2.xyz' };
  it.each(['xyz', 'sdf'] as const)('round trips %s with 3D coordinates', (format) => {
    const out = createExport(format, snapshot, '');
    const parsed = parseStructureFile(out.name, out.content);
    expect(parsed.structures[0].coords).toEqual(molecule.coords);
    expect(out.name).not.toMatch(/[/\\]/);
  });
  it('downloads the editable 2D MOL rather than relabeling 3D', () => {
    expect(createExport('mol', snapshot, '').content).toBe(two);
  });
  it('permits standalone QCL and rejects empty code', () => {
    expect(createExport('qcl', null, 'print(1)').name).toMatch(/\.py$/);
    expect(() => createExport('qcl', null, ' ')).toThrow();
  });
  it('rejects missing or non-finite molecular state and missing 2D', () => {
    expect(() => createExport('xyz', null, '')).toThrow();
    expect(() =>
      createExport(
        'xyz',
        {
          ...snapshot,
          molecule: {
            ...molecule,
            coords: [
              [NaN, 0, 0],
              [0, 0, 0],
            ],
          },
        },
        '',
      ),
    ).toThrow();
    expect(() => createExport('mol', { ...snapshot, molfile2d: null }, '')).toThrow();
  });
});
