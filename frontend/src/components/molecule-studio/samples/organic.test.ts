// @vitest-environment node
/** Organic samples expose literal geometries and CPU-only, measured-result workflows. */
import { describe, expect, it } from 'vitest';
import { parseQcl } from '../qcl/parser';
import { ORGANIC_SAMPLES } from './organic';

describe('organic QCL examples', () => {
  it('covers all five requested families with independently named scripts', () => {
    expect(ORGANIC_SAMPLES).toHaveLength(8);
    expect(new Set(ORGANIC_SAMPLES.map((s) => s.fileName)).size).toBe(8);
    expect(ORGANIC_SAMPLES.map((s) => s.fileName)).toEqual(
      expect.arrayContaining([
        'organic_acenes.py',
        'organic_thiophene_oligomers.py',
        'organic_bithiophene_scan.py',
        'organic_biphenyl_scan.py',
        'organic_aspirin_conformers.py',
        'organic_ibuprofen_conformers.py',
        'organic_polyethylene_segment.py',
        'organic_polythiophene_segment.py',
      ]),
    );
  });
  it.each([
    ['organic_acenes.py', ['C6H6', 'C10H8', 'C14H10']],
    ['organic_thiophene_oligomers.py', ['C4H4S', 'C8H6S2', 'C12H8S3', 'C16H10S4']],
    ['organic_bithiophene_scan.py', Array(5).fill('C8H6S2')],
    ['organic_biphenyl_scan.py', Array(5).fill('C12H10')],
    ['organic_aspirin_conformers.py', Array(3).fill('C9H8O4')],
    ['organic_ibuprofen_conformers.py', Array(3).fill('C13H18O2')],
    ['organic_polyethylene_segment.py', Array(3).fill('C8H18')],
    ['organic_polythiophene_segment.py', Array(3).fill('C16H10S4')],
  ])('%s parses every literal geometry with the expected formula', (name, formulas) => {
    const source = ORGANIC_SAMPLES.find((s) => s.fileName === name)!.content;
    const parsed = parseQcl(source);
    expect(parsed.diagnostics.filter((d) => d.severity !== 'info')).toEqual([]);
    expect(parsed.molecules.map((m) => m.formula)).toEqual(formulas);
    for (const mol of parsed.molecules) {
      expect(mol.basis).toBe('sto-3g');
      expect(mol.unit).toBe('angstrom');
      expect(mol.structure).not.toBeNull();
      const coords = mol.structure!.coords;
      for (let i = 0; i < coords.length; i++) {
        expect(coords[i].every(Number.isFinite)).toBe(true);
        for (let j = 0; j < i; j++) {
          expect(Math.hypot(...coords[i].map((x, k) => x - coords[j][k]))).toBeGreaterThan(0.65);
        }
      }
    }
  });
  it('executes plans, validates finite results, emits standard XYZ, and never selects billed devices', () => {
    for (const { content } of ORGANIC_SAMPLES) {
      expect(content).toContain('plan.run(');
      expect(content).toContain('math.isfinite');
      expect(content).toContain('allow_nan=False');
      expect(content).toContain('QAP_SERIES ');
      expect(content).toContain('"xyz": xyz');
      expect(content).toContain('qcl.Cluster.local().cpus[0]');
      expect(content).not.toMatch(/cluster\.(gpus|qpus)|qcl\.(sample|fci|ccsd)/);
      expect(content).toContain('if __name__ == "__main__":');
      expect(content).toContain('MMFF94');
    }
  });
  it('does not mislabel orbital gaps as optical or bulk band gaps', () => {
    expect(ORGANIC_SAMPLES[0].content).toContain('not an optical excitation');
    expect(ORGANIC_SAMPLES[1].content).toContain('not a bulk band gap');
  });
  it.each(['organic_bithiophene_scan.py', 'organic_biphenyl_scan.py'])(
    '%s preserves bond lengths while reaching each advertised angle',
    (name) => {
      const mols = parseQcl(ORGANIC_SAMPLES.find((s) => s.fileName === name)!.content).molecules;
      const sub = (a: number[], b: number[]) => a.map((v, i) => v - b[i]);
      const dot = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i], 0);
      const cross = (a: number[], b: number[]) => [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
      ];
      for (const [i, mol] of mols.entries()) {
        const p = mol.structure!.coords;
        const axis = sub(p[4], p[3]);
        const length = Math.hypot(...axis);
        const n = axis.map((v) => v / length);
        const u = sub(p[2], p[3]),
          v = sub(p[5], p[4]);
        const a = sub(
          u,
          n.map((x) => x * dot(u, n)),
        );
        const b = sub(
          v,
          n.map((x) => x * dot(v, n)),
        );
        const angle = (Math.atan2(dot(cross(n, a), b), dot(a, b)) * 180) / Math.PI;
        expect(Math.cos((angle * Math.PI) / 180)).toBeCloseTo(Math.cos((i * 45 * Math.PI) / 180), 6);
        expect(length).toBeCloseTo(Math.hypot(...sub(mols[0].structure!.coords[4], mols[0].structure!.coords[3])), 6);
      }
    },
  );
});
