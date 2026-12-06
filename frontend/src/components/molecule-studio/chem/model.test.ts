// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { normalizeElementSymbol } from './elements';
import {
  defaultMultiplicity,
  electronCount,
  hillFormula,
  isMultiplicityConsistent,
} from './model';

describe('normalizeElementSymbol', () => {
  it.each([
    ['CL', 'Cl'],
    ['c', 'C'],
    ['C.ar', 'C'],
    ['N.pl3', 'N'],
    ['8', 'O'],
    ['H12', 'H'],
    ['Cl1', 'Cl'],
    ['Br', 'Br'],
  ])('%s → %s', (raw, expected) => {
    expect(normalizeElementSymbol(raw)).toBe(expected);
  });

  it('无法识别时返回 undefined', () => {
    expect(normalizeElementSymbol('Xx')).toBeUndefined();
    expect(normalizeElementSymbol('')).toBeUndefined();
    expect(normalizeElementSymbol('*')).toBeUndefined();
  });
});

describe('分子式与电子数', () => {
  it('Hill 体系：有碳时 C、H 在前', () => {
    expect(hillFormula(['O', 'C', 'C', 'H', 'H', 'H', 'H', 'H', 'H'])).toBe('C2H6O');
    expect(hillFormula(['O', 'H', 'H'])).toBe('H2O');
    expect(hillFormula(['N', 'N'])).toBe('N2');
    expect(hillFormula(['Na', 'Cl'])).toBe('ClNa');
  });

  it('电子数与默认自旋多重度', () => {
    const water = ['O', 'H', 'H'].map((element) => ({ element, charge: 0, radical: 0 }));
    expect(electronCount(water, 0)).toBe(10);
    expect(defaultMultiplicity(10)).toBe(1);
    expect(defaultMultiplicity(11)).toBe(2);
  });

  it('电子数奇偶与自旋多重度是否匹配', () => {
    expect(isMultiplicityConsistent(10, 1)).toBe(true);
    expect(isMultiplicityConsistent(10, 2)).toBe(false);
    expect(isMultiplicityConsistent(11, 2)).toBe(true);
    expect(isMultiplicityConsistent(16, 3)).toBe(true);
    expect(isMultiplicityConsistent(16, 0)).toBe(false);
  });
});
