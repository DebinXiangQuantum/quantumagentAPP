// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { distance } from '../chem/model';
import { QCL_SAMPLES } from '../samples';
import { BOHR_IN_ANGSTROM, parseAtomString } from './atoms';
import { parseQcl } from './parser';

const sample = (name: string) => QCL_SAMPLES.find((s) => s.fileName === name)!.content;

describe('原子字符串（PySCF 写法）', () => {
  it('分号、换行、逗号分隔与注释', () => {
    const r = parseAtomString('# 氮气\nN 0 0 0; N, 0, 0, 1.098');
    expect(r.atoms.map((a) => a.element)).toEqual(['N', 'N']);
    expect(r.coords[1]).toEqual([0, 0, 1.098]);
  });

  it('bohr 换算为 Å', () => {
    const r = parseAtomString('H 0 0 0; H 0 0 1.4', 'bohr');
    expect(r.coords[1][2]).toBeCloseTo(1.4 * BOHR_IN_ANGSTROM, 12);
  });

  it('Z-matrix：键长、键角、二面角', () => {
    const r = parseAtomString('C\nO 1 1.2\nH 1 1.1 2 120\nH 1 1.1 2 120 3 180');
    const [c, o, h1, h2] = r.coords;
    expect(distance(c, o)).toBeCloseTo(1.2, 9);
    expect(distance(c, h1)).toBeCloseTo(1.1, 9);
    expect(distance(c, h2)).toBeCloseTo(1.1, 9);
    const angle = (a: number[], b: number[], d: number[]) => {
      const u = a.map((v, i) => v - b[i]);
      const w = d.map((v, i) => v - b[i]);
      const cos = (u[0] * w[0] + u[1] * w[1] + u[2] * w[2]) / (Math.hypot(...u) * Math.hypot(...w));
      return (Math.acos(cos) * 180) / Math.PI;
    };
    expect(angle(h1, c, o)).toBeCloseTo(120, 6);
    expect(angle(h2, c, o)).toBeCloseTo(120, 6);
    // 二面角 180°：四个原子共面
    const n = [h1, o, h2].map((p) => p.map((v, i) => v - c[i]));
    const det =
      n[0][0] * (n[1][1] * n[2][2] - n[1][2] * n[2][1]) -
      n[0][1] * (n[1][0] * n[2][2] - n[1][2] * n[2][0]) +
      n[0][2] * (n[1][0] * n[2][1] - n[1][1] * n[2][0]);
    expect(Math.abs(det)).toBeLessThan(1e-9);
  });

  it('幽灵原子不计入结构', () => {
    const r = parseAtomString('H 0 0 0; H 0 0 0.74; ghost-H 0 0 3; ghost-H 0 0 3.74');
    expect(r.atoms).toHaveLength(2);
    expect(r.ghosts).toBe(2);
  });

  it.each([
    ['O\nH 1', 'Z-matrix 第 2 行应有 3 个字段'],
    ['N 0 0 0; N 0 x 1', '坐标不是有效数字'],
    ['Qq 0 0 0', '无法识别的元素'],
    ['O\nH 2 0.96', '引用的原子编号'],
    ['', '原子字符串是空的'],
  ])('格式错误给出中文说明：%s', (text, message) => {
    expect(() => parseAtomString(text)).toThrowError(message);
  });
});

describe('parseQcl', () => {
  it('截图示例：d 取 compile() 实参 1.1，可被滑块覆盖', () => {
    const r = parseQcl(sample('n2_point.py'));
    expect(r.molecules).toHaveLength(1);
    const m = r.molecules[0];
    expect(m.basis).toBe('cc-pvdz');
    expect(m.formula).toBe('N2');
    expect(m.structure!.coords[1]).toEqual([0, 0, 1.1]);
    expect(r.parameters).toEqual([expect.objectContaining({ name: 'd', defaultValue: 1.1, source: 'compile' })]);
    const moved = parseQcl(sample('n2_point.py'), { d: 2.5 });
    expect(moved.molecules[0].structure!.coords[1]).toEqual([0, 0, 2.5]);
    expect(r.diagnostics.filter((d) => d.severity !== 'info')).toEqual([]);
  });

  it('解离曲线：for 循环遍历 compile 传入的序列（经 argparse 默认值）', () => {
    const r = parseQcl(sample('n2_curve.py'));
    const p = r.parameters.find((x) => x.name === 'distance')!;
    expect(p.source).toBe('loop');
    expect(p.values).toEqual([0.9, 1.0, 1.098, 1.2, 1.4, 1.6, 1.9, 2.2]);
    expect(p.defaultValue).toBe(0.9);
    expect(r.molecules[0].basis).toBe('cc-pvdz');
    expect(r.molecules[0].structure!.coords[1][2]).toBe(0.9);
    expect(parseQcl(sample('n2_curve.py'), { distance: 1.9 }).molecules[0].structure!.coords[1][2]).toBe(1.9);
  });

  it('多个分子；spin 是未成对电子数', () => {
    const r = parseQcl(sample('reaction_energy.py'));
    expect(r.molecules.map((m) => m.formula)).toEqual(['H2', 'H']);
    expect(r.molecules[1].spin).toBe(1);
    expect(r.parameters).toEqual([]);
    expect(r.diagnostics.filter((d) => d.severity !== 'info')).toEqual([]);
  });

  it('Z-matrix + bohr，关键字参数 basis / unit', () => {
    const r = parseQcl(sample('water_zmatrix.py'));
    const m = r.molecules[0];
    expect(m.unit).toBe('bohr');
    expect(m.basis).toBe('6-31g');
    expect(m.variable).toBe('water');
    const [o, h] = m.structure!.coords;
    expect(distance(o, h)).toBeCloseTo(1.809 * BOHR_IN_ANGSTROM, 9);
  });

  it('import qcl as q 与 from qcl import Molecule', () => {
    const a = parseQcl('import qcl as q\nm = q.Molecule("H 0 0 0; H 0 0 0.74", "sto-3g")');
    expect(a.molecules[0].formula).toBe('H2');
    const b = parseQcl('from qcl import Molecule\nm = Molecule("Li 0 0 0", "sto-3g", spin=1)');
    expect(b.molecules[0].formula).toBe('Li');
  });

  it('f-string 中的算术、math 函数与格式说明', () => {
    const src = [
      'import math, qcl',
      'R = 0.96',
      'THETA = 104.5',
      'water = qcl.Molecule(',
      '    f"O 0 0 0; H {R:.4f} 0 0; H {R*math.cos(math.radians(THETA)):.6f} {R*math.sin(math.radians(THETA)):.6f} 0",',
      '    "sto-3g")',
    ].join('\n');
    const m = parseQcl(src).molecules[0];
    const [o, h1, h2] = m.structure!.coords;
    expect(distance(o, h1)).toBeCloseTo(0.96, 6);
    expect(distance(o, h2)).toBeCloseTo(0.96, 5);
  });

  it('函数默认值作为参数默认值；未给出取值的参数提示填写', () => {
    const src = [
      'import qcl',
      '@qcl.workflow',
      'def scan(d=0.74, cpu=None):',
      '    return qcl.Molecule(f"H 0 0 0; H 0 0 {d}", "sto-3g")',
      '@qcl.workflow',
      'def other(r, cpu):',
      '    return qcl.Molecule(f"He 0 0 0; He 0 0 {r}", "sto-3g")',
    ].join('\n');
    const res = parseQcl(src);
    expect(res.parameters.find((p) => p.name === 'd')).toMatchObject({ defaultValue: 0.74, source: 'default' });
    expect(res.parameters.find((p) => p.name === 'r')).toMatchObject({ defaultValue: null });
    expect(res.molecules[1].structure).toBeNull();
    expect(res.diagnostics.some((d) => d.message.includes('参数 r'))).toBe(true);
    expect(parseQcl(src, { r: 3 }).molecules[1].structure!.coords[1][2]).toBe(3);
  });

  it('缺少 basis、单位不合法、原子格式错误时给出提示（带行号）', () => {
    const res = parseQcl([
      'import qcl',
      'a = qcl.Molecule("H 0 0 0; H 0 0 0.74")',
      'b = qcl.Molecule("H 0 0 0", "sto-3g", spin=1, unit="nm")',
      'c = qcl.Molecule("H 0 0; H 0 0 1", "sto-3g")',
    ].join('\n'));
    expect(res.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ line: 2, severity: 'warning', message: expect.stringContaining('缺少基组') }),
        expect.objectContaining({ line: 3, severity: 'error', message: expect.stringContaining('unit 只能是') }),
        expect.objectContaining({ line: 4, severity: 'error' }),
      ]),
    );
    expect(res.molecules[0].structure).not.toBeNull();
    expect(res.molecules[1].structure).toBeNull();
  });

  it('电子数与 spin 奇偶不匹配时提示', () => {
    const res = parseQcl('import qcl\nm = qcl.Molecule("H 0 0 0", "sto-3g")');
    expect(res.diagnostics.some((d) => d.message.includes('spin=0 不匹配'))).toBe(true);
  });

  it('几何改动方法、无法静态确定的原子、语法错误', () => {
    const res = parseQcl([
      'import qcl',
      '@qcl.workflow',
      'def scan(molecule, angles, cpu):',
      '    def point(angle, lane):',
      '        g = molecule.set_dihedral(0, 1, 2, 3, angle)',
      '        return qcl.scf.hf(g).to(lane).energy',
      '    return qcl.map(point, angles).to([cpu])',
      'geom = open("h2o.xyz").read()',
      'm = qcl.Molecule(geom, "sto-3g")',
      'x = (1,',
    ].join('\n'));
    expect(res.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ line: 5, severity: 'info', message: expect.stringContaining('set_dihedral') }),
        expect.objectContaining({ line: 9, severity: 'warning', message: expect.stringContaining('无法静态确定原子坐标') }),
        expect.objectContaining({ severity: 'error', message: expect.stringContaining('语法错误') }),
      ]),
    );
  });

  it('空代码与没有分子的代码', () => {
    expect(parseQcl('   ')).toEqual({ molecules: [], parameters: [], diagnostics: [] });
    expect(parseQcl('import qcl\nprint(1)').diagnostics[0].message).toContain('没有找到 qcl.Molecule');
  });
});
