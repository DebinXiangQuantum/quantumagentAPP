// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { perceiveBonds, perceiveConnectivity } from './bondPerception';
import { defaultMultiplicity, electronCount, type Vec3 } from './model';

type AtomRow = [string, number, number, number];

function split(rows: AtomRow[]) {
  return {
    elements: rows.map((r) => r[0]),
    coords: rows.map((r) => [r[1], r[2], r[3]] as Vec3),
  };
}

function perceive(rows: AtomRow[], totalCharge = 0, multiplicity?: number) {
  const { elements, coords } = split(rows);
  const electrons = electronCount(elements.map((e) => ({ element: e, charge: 0, radical: 0 })), totalCharge);
  return perceiveBonds(elements, coords, {
    totalCharge,
    multiplicity: multiplicity ?? defaultMultiplicity(electrons),
  });
}

function orderBetween(res: ReturnType<typeof perceive>, a: number, b: number) {
  return res.bonds.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a))?.order;
}

const N2: AtomRow[] = [
  ['N', 0, 0, 0],
  ['N', 0, 0, 1.098],
];
const WATER: AtomRow[] = [
  ['O', 0, 0, 0.1173],
  ['H', 0, 0.7572, -0.4692],
  ['H', 0, -0.7572, -0.4692],
];
const s60 = Math.sin(Math.PI / 3);
const BENZENE: AtomRow[] = [
  ['C', 1.39, 0, 0], ['C', 0.695, 1.39 * s60, 0], ['C', -0.695, 1.39 * s60, 0],
  ['C', -1.39, 0, 0], ['C', -0.695, -1.39 * s60, 0], ['C', 0.695, -1.39 * s60, 0],
  ['H', 2.48, 0, 0], ['H', 1.24, 2.48 * s60, 0], ['H', -1.24, 2.48 * s60, 0],
  ['H', -2.48, 0, 0], ['H', -1.24, -2.48 * s60, 0], ['H', 1.24, -2.48 * s60, 0],
];
const ACETYLENE: AtomRow[] = [
  ['C', 0, 0, 0.6015], ['C', 0, 0, -0.6015], ['H', 0, 0, 1.6635], ['H', 0, 0, -1.6635],
];
const CO2: AtomRow[] = [
  ['C', 0, 0, 0], ['O', 0, 0, 1.16], ['O', 0, 0, -1.16],
];
const NITROMETHANE: AtomRow[] = [
  ['N', 0, 0, 0], ['O', 0, 1.08, 0.62], ['O', 0, -1.08, 0.62], ['C', 0, 0, -1.49],
  ['H', 1.03, 0, -1.84], ['H', -0.515, 0.892, -1.84], ['H', -0.515, -0.892, -1.84],
];
const ACETATE: AtomRow[] = [
  ['C', 0, 0, 0], ['C', 1.52, 0, 0], ['O', 2.15, 1.1, 0], ['O', 2.15, -1.1, 0],
  ['H', -0.36, 1.03, 0], ['H', -0.36, -0.515, 0.892], ['H', -0.36, -0.515, -0.892],
];
const h = 1.01 / Math.sqrt(3);
const AMMONIUM: AtomRow[] = [
  ['N', 0, 0, 0], ['H', h, h, h], ['H', -h, -h, h], ['H', -h, h, -h], ['H', h, -h, -h],
];
const METHYL: AtomRow[] = [
  ['C', 0, 0, 0], ['H', 1.079, 0, 0], ['H', -0.5395, 0.9344, 0], ['H', -0.5395, -0.9344, 0],
];

describe('perceiveConnectivity', () => {
  it('氢原子只连最近的一个原子', () => {
    const { elements, coords } = split(WATER);
    const { pairs } = perceiveConnectivity(elements, coords);
    expect(pairs).toHaveLength(2);
    expect(pairs.every(([a, b]) => a === 0 || b === 0)).toBe(true);
  });

  it('距离过近的原子不连键并给出提示', () => {
    const { elements, coords } = split([['C', 0, 0, 0], ['C', 0, 0, 0.1]]);
    const res = perceiveConnectivity(elements, coords);
    expect(res.pairs).toHaveLength(0);
    expect(res.warnings[0]).toContain('小于 0.4 Å');
  });
});

describe('perceiveBonds 键级推断', () => {
  it('N₂ 键长 1.098 Å 得到三键', () => {
    const res = perceive(N2);
    expect(res.status).toBe('ok');
    expect(res.bonds).toEqual([{ a: 0, b: 1, order: 3 }]);
  });

  it('水是两根单键、没有电荷', () => {
    const res = perceive(WATER);
    expect(res.status).toBe('ok');
    expect(res.bonds.map((b) => b.order)).toEqual([1, 1]);
    expect(res.charges).toEqual([0, 0, 0]);
  });

  it('苯得到交替的单双键，每个碳恰好一根双键', () => {
    const res = perceive(BENZENE);
    expect(res.status).toBe('ok');
    expect(res.bonds).toHaveLength(12);
    const doubles = res.bonds.filter((b) => b.order === 2);
    expect(doubles).toHaveLength(3);
    for (let c = 0; c < 6; c++) {
      expect(doubles.filter((b) => b.a === c || b.b === c)).toHaveLength(1);
    }
  });

  it('乙炔得到三键，CO₂ 得到两根双键', () => {
    expect(orderBetween(perceive(ACETYLENE), 0, 1)).toBe(3);
    const co2 = perceive(CO2);
    expect(orderBetween(co2, 0, 1)).toBe(2);
    expect(orderBetween(co2, 0, 2)).toBe(2);
  });

  it('硝基甲烷：N⁺、一个 O⁻、一根 N=O', () => {
    const res = perceive(NITROMETHANE);
    expect(res.status).toBe('ok');
    expect(res.charges[0]).toBe(1);
    expect([res.charges[1], res.charges[2]].sort()).toEqual([-1, 0]);
    const no = [orderBetween(res, 0, 1), orderBetween(res, 0, 2)].sort();
    expect(no).toEqual([1, 2]);
  });

  it('乙酸根（总电荷 −1）：一个 C=O、一个 O⁻', () => {
    const res = perceive(ACETATE, -1);
    expect(res.status).toBe('ok');
    expect([res.charges[2], res.charges[3]].sort()).toEqual([-1, 0]);
    expect([orderBetween(res, 1, 2), orderBetween(res, 1, 3)].sort()).toEqual([1, 2]);
  });

  it('乙酸根按中性处理时（奇数电子）得到氧自由基', () => {
    const res = perceive(ACETATE, 0);
    expect(res.status).toBe('ok');
    expect(res.radicals.reduce((a, b) => a + b, 0)).toBe(1);
  });

  it('铵离子：总电荷 +1 时正常，总电荷 0 时提示不一致', () => {
    const ok = perceive(AMMONIUM, 1);
    expect(ok.status).toBe('ok');
    expect(ok.charges[0]).toBe(1);
    const mismatch = perceive(AMMONIUM, 0);
    expect(mismatch.status).toBe('charge-mismatch');
    expect(mismatch.warnings.join()).toContain('不一致');
  });

  it('甲基自由基：碳上 1 个未成对电子', () => {
    const res = perceive(METHYL);
    expect(res.status).toBe('ok');
    expect(res.radicals[0]).toBe(1);
  });

  it('无法满足价态时退回单键并提示', () => {
    const res = perceive([['C', 0, 0, 0]], 0, 1);
    expect(res.status).toBe('fallback');
    expect(res.warnings.join()).toContain('已按单键显示');
  });
});
