// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { SAMPLE_FILES } from '../../samples';
import { buildMolecule } from '../build';
import { distance } from '../model';
import {
  FileParseError,
  parseMolfileRecord,
  parsePdb,
  parseSdf,
  parseStructureFile,
  parseXyz,
  writeMolfile,
} from './index';

const sample = (name: string) => {
  const s = SAMPLE_FILES.find((f) => f.fileName === name);
  if (!s) throw new Error(`缺少示例 ${name}`);
  return s.content;
};

const build = (fileName: string, opts: { totalCharge?: number; multiplicity?: number } = {}) => {
  const out = parseStructureFile(fileName, sample(fileName));
  return buildMolecule(out.structures[0], { ...opts, sourceLabel: fileName });
};

const countOrders = (orders: number[]) =>
  orders.reduce<Record<number, number>>((acc, o) => ({ ...acc, [o]: (acc[o] ?? 0) + 1 }), {});

describe('XYZ', () => {
  it('读取 N₂ 并推断出三键', () => {
    const mol = build('n2.xyz');
    expect(mol.atoms.map((a) => a.element)).toEqual(['N', 'N']);
    expect(mol.bonds).toEqual([{ a: 0, b: 1, order: 3 }]);
    expect(mol.bondsPerceived).toBe(true);
    expect(distance(mol.coords[0], mol.coords[1])).toBeCloseTo(1.098, 3);
  });

  it('多帧文件得到多个分子', () => {
    const out = parseXyz(sample('n2_scan.xyz'));
    expect(out.structures).toHaveLength(5);
    expect(out.structures[4].name).toContain('1.800');
  });

  it.each([
    ['abc\ncomment\n', '第 1 行应为原子数'],
    ['3\nc\nO 0 0 0\nH 0 0 1\n', '只读到 2 个'],
    ['1\nc\nO 0 x 0\n', '坐标不是有效数字'],
    ['1\nc\nQq 0 0 0\n', '无法识别的元素'],
  ])('错误内容给出中文说明：%#', (text, message) => {
    expect(() => parseXyz(text)).toThrowError(message);
  });
});

describe('PDB', () => {
  it('水：读取元素列与 CONECT，推断为两根单键', () => {
    const out = parsePdb(sample('water.pdb'));
    expect(out.structures[0].atoms.map((a) => a.element)).toEqual(['O', 'H', 'H']);
    expect(out.structures[0].bonds).toHaveLength(2);
    const mol = build('water.pdb');
    expect(mol.bonds.map((b) => b.order)).toEqual([1, 1]);
  });

  it('苯：CONECT 只有连接关系，键级推断为 3 双 9 单', () => {
    const mol = build('benzene.pdb');
    expect(countOrders(mol.bonds.map((b) => b.order))).toEqual({ 1: 9, 2: 3 });
  });

  it('缺少元素列时从原子名推断', () => {
    const text = [
      'HETATM    1 CL1  LIG A   1       0.000   0.000   0.000  1.00  0.00',
      'HETATM    2  C1  LIG A   1       1.770   0.000   0.000  1.00  0.00',
    ].join('\n');
    expect(parsePdb(text).structures[0].atoms.map((a) => a.element)).toEqual(['Cl', 'C']);
  });
});

describe('MOL2', () => {
  it('苯的芳香键被 Kekulé 化，部分电荷之和作为建议总电荷', () => {
    const out = parseStructureFile('benzene.mol2', sample('benzene.mol2'));
    expect(out.structures[0].suggestedTotalCharge).toBe(0);
    const mol = build('benzene.mol2');
    expect(countOrders(mol.bonds.map((b) => b.order))).toEqual({ 1: 9, 2: 3 });
    expect(mol.bondsPerceived).toBe(false);
  });

  it('水的键直接使用文件给出的键级', () => {
    expect(build('water.mol2').bonds.map((b) => b.order)).toEqual([1, 1]);
  });
});

describe('SDF / MOL', () => {
  it('读取苯（V2000）并保留坐标与键级', () => {
    const mol = build('benzene.sdf');
    expect(mol.atoms).toHaveLength(12);
    expect(countOrders(mol.bonds.map((b) => b.order))).toEqual({ 1: 9, 2: 3 });
    expect(mol.coords[0]).toEqual([1.39, 0, 0]);
  });

  it('M  CHG 覆盖原子行里的电荷', () => {
    const text = [
      'ammonium', '  QCMS    00000000003D', '',
      '  1  0  0  0  0  0  0  0  0  0999 V2000',
      '    0.0000    0.0000    0.0000 N   0  0  0  0  0  0  0  0  0  0  0  0',
      'M  CHG  1   1   1',
      'M  END',
    ];
    const s = parseMolfileRecord(text);
    expect(s.atoms[0].charge).toBe(1);
    expect(s.hasChargeInfo).toBe(true);
  });

  it('读取 V3000', () => {
    const text = [
      'water', '  QCMS    00000000003D', '',
      '  0  0  0     0  0            999 V3000',
      'M  V30 BEGIN CTAB',
      'M  V30 COUNTS 3 2 0 0 0',
      'M  V30 BEGIN ATOM',
      'M  V30 1 O 0 0 0.1173 0',
      'M  V30 2 H 0 0.7572 -0.4692 0',
      'M  V30 3 H 0 -0.7572 -0.4692 0',
      'M  V30 END ATOM',
      'M  V30 BEGIN BOND',
      'M  V30 1 1 1 2',
      'M  V30 2 1 1 3',
      'M  V30 END BOND',
      'M  V30 END CTAB',
      'M  END',
    ];
    const s = parseMolfileRecord(text);
    expect(s.atoms.map((a) => a.element)).toEqual(['O', 'H', 'H']);
    expect(s.bonds).toHaveLength(2);
    expect(s.is2D).toBe(false);
  });

  it('标注为 2D 的文件识别为只有 2D 坐标', () => {
    const text = sample('water.sdf').replace('00000000003D', '00000000002D');
    expect(parseSdf(text).structures[0].is2D).toBe(true);
  });

  it('写出再读回，坐标、电荷与自由基保持不变', () => {
    const mol = build('water.xyz');
    const withCharge = { ...mol, atoms: mol.atoms.map((a, i) => (i === 0 ? { ...a, charge: -1, radical: 1 } : a)) };
    const back = parseMolfileRecord(writeMolfile(withCharge).split('\n'));
    expect(back.coords).toEqual(mol.coords);
    expect(back.atoms[0]).toEqual({ element: 'O', charge: -1, radical: 1 });
  });
});

describe('格式检查', () => {
  it('扩展名与内容不符时提示真实格式', () => {
    expect(() => parseStructureFile('water.pdb', sample('water.xyz'))).toThrowError(/内容更像 XYZ/);
  });

  it('不支持的扩展名', () => {
    expect(() => parseStructureFile('model.cif', 'data_x')).toThrowError(/不支持的文件格式/);
  });

  it('错误类型为 FileParseError', () => {
    try {
      parseStructureFile('empty.xyz', '   ');
    } catch (e) {
      expect(e).toBeInstanceOf(FileParseError);
    }
  });
});

describe('全部示例文件都能解析', () => {
  it.each(SAMPLE_FILES.map((s) => [s.fileName]))('%s', (fileName) => {
    const out = parseStructureFile(fileName, sample(fileName));
    for (const s of out.structures) {
      const mol = buildMolecule(s, { sourceLabel: fileName });
      expect(mol.warnings).toEqual([]);
      expect(mol.atoms.length).toBeGreaterThan(0);
    }
  });
});
