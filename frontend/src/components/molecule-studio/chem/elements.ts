/**
 * 元素表：符号、原子序数、单键共价半径（Å，取自 Cordero 等 2008 年的数据）。
 * 只收录有机小分子及常见无机元素；镧系等未收录元素会被解析器报为不支持。
 */
export interface ElementInfo {
  symbol: string;
  z: number;
  covalentRadius: number;
}

const DATA: ReadonlyArray<readonly [string, number, number]> = [
  ['H', 1, 0.31], ['He', 2, 0.28], ['Li', 3, 1.28], ['Be', 4, 0.96], ['B', 5, 0.84],
  ['C', 6, 0.76], ['N', 7, 0.71], ['O', 8, 0.66], ['F', 9, 0.57], ['Ne', 10, 0.58],
  ['Na', 11, 1.66], ['Mg', 12, 1.41], ['Al', 13, 1.21], ['Si', 14, 1.11], ['P', 15, 1.07],
  ['S', 16, 1.05], ['Cl', 17, 1.02], ['Ar', 18, 1.06], ['K', 19, 2.03], ['Ca', 20, 1.76],
  ['Sc', 21, 1.7], ['Ti', 22, 1.6], ['V', 23, 1.53], ['Cr', 24, 1.39], ['Mn', 25, 1.39],
  ['Fe', 26, 1.32], ['Co', 27, 1.26], ['Ni', 28, 1.24], ['Cu', 29, 1.32], ['Zn', 30, 1.22],
  ['Ga', 31, 1.22], ['Ge', 32, 1.2], ['As', 33, 1.19], ['Se', 34, 1.2], ['Br', 35, 1.2],
  ['Kr', 36, 1.16], ['Rb', 37, 2.2], ['Sr', 38, 1.95], ['Y', 39, 1.9], ['Zr', 40, 1.75],
  ['Nb', 41, 1.64], ['Mo', 42, 1.54], ['Tc', 43, 1.47], ['Ru', 44, 1.46], ['Rh', 45, 1.42],
  ['Pd', 46, 1.39], ['Ag', 47, 1.45], ['Cd', 48, 1.44], ['In', 49, 1.42], ['Sn', 50, 1.39],
  ['Sb', 51, 1.39], ['Te', 52, 1.38], ['I', 53, 1.39], ['Xe', 54, 1.4], ['Cs', 55, 2.44],
  ['Ba', 56, 2.15], ['La', 57, 2.07], ['Hf', 72, 1.75], ['Ta', 73, 1.7], ['W', 74, 1.62],
  ['Re', 75, 1.51], ['Os', 76, 1.44], ['Ir', 77, 1.41], ['Pt', 78, 1.36], ['Au', 79, 1.36],
  ['Hg', 80, 1.32], ['Tl', 81, 1.45], ['Pb', 82, 1.46], ['Bi', 83, 1.48],
];

const BY_SYMBOL = new Map<string, ElementInfo>();
const BY_Z = new Map<number, ElementInfo>();
for (const [symbol, z, covalentRadius] of DATA) {
  const info = { symbol, z, covalentRadius };
  BY_SYMBOL.set(symbol, info);
  BY_Z.set(z, info);
}

export function getElement(symbol: string): ElementInfo | undefined {
  return BY_SYMBOL.get(symbol);
}

export function getElementByZ(z: number): ElementInfo | undefined {
  return BY_Z.get(z);
}

/**
 * 把文件里各种写法的元素名规范成标准符号：
 * "CL"/"cl" → "Cl"，mol2 原子类型 "C.ar"/"N.pl3" → "C"/"N"，原子序数 "8" → "O"。
 * 无法识别时返回 undefined。
 */
export function normalizeElementSymbol(raw: string): string | undefined {
  let s = raw.trim();
  if (!s) return undefined;
  if (/^\d+$/.test(s)) return getElementByZ(Number(s))?.symbol;
  const dot = s.indexOf('.');
  if (dot > 0) s = s.slice(0, dot);
  const letters = s.match(/^[A-Za-z]{1,2}/)?.[0];
  if (!letters) return undefined;
  if (letters.length === 2) {
    const two = letters.charAt(0).toUpperCase() + letters.charAt(1).toLowerCase();
    if (BY_SYMBOL.has(two)) return two;
  }
  const one = letters.charAt(0).toUpperCase();
  return BY_SYMBOL.has(one) ? one : undefined;
}

/** 过渡金属（第一阶段不支持，遇到时给出提示）。 */
const TRANSITION_METALS = new Set([
  'Sc', 'Ti', 'V', 'Cr', 'Mn', 'Fe', 'Co', 'Ni', 'Cu', 'Zn',
  'Y', 'Zr', 'Nb', 'Mo', 'Tc', 'Ru', 'Rh', 'Pd', 'Ag', 'Cd',
  'La', 'Hf', 'Ta', 'W', 'Re', 'Os', 'Ir', 'Pt', 'Au', 'Hg',
]);

export function isTransitionMetal(symbol: string): boolean {
  return TRANSITION_METALS.has(symbol);
}

/** 价态：成键数（键级之和）与对应的形式电荷，按优先顺序排列。 */
export interface ValenceState {
  valence: number;
  charge: number;
}

const HALOGEN: ValenceState[] = [
  { valence: 1, charge: 0 },
  { valence: 0, charge: -1 },
];

const VALENCE_STATES: Record<string, ValenceState[]> = {
  H: [{ valence: 1, charge: 0 }],
  B: [{ valence: 3, charge: 0 }, { valence: 4, charge: -1 }],
  C: [{ valence: 4, charge: 0 }],
  N: [{ valence: 3, charge: 0 }, { valence: 4, charge: 1 }, { valence: 2, charge: -1 }],
  O: [{ valence: 2, charge: 0 }, { valence: 1, charge: -1 }, { valence: 3, charge: 1 }],
  F: HALOGEN,
  Cl: HALOGEN,
  Br: HALOGEN,
  I: HALOGEN,
  Si: [{ valence: 4, charge: 0 }],
  P: [{ valence: 3, charge: 0 }, { valence: 5, charge: 0 }, { valence: 4, charge: 1 }],
  S: [
    { valence: 2, charge: 0 },
    { valence: 4, charge: 0 },
    { valence: 6, charge: 0 },
    { valence: 1, charge: -1 },
    { valence: 3, charge: 1 },
  ],
  Se: [{ valence: 2, charge: 0 }, { valence: 4, charge: 0 }, { valence: 6, charge: 0 }],
  As: [{ valence: 3, charge: 0 }, { valence: 5, charge: 0 }],
  Li: [{ valence: 1, charge: 0 }, { valence: 0, charge: 1 }],
  Na: [{ valence: 1, charge: 0 }, { valence: 0, charge: 1 }],
  K: [{ valence: 1, charge: 0 }, { valence: 0, charge: 1 }],
  Mg: [{ valence: 2, charge: 0 }, { valence: 0, charge: 2 }],
  Ca: [{ valence: 2, charge: 0 }, { valence: 0, charge: 2 }],
};

/** 返回某元素可能的价态；未收录的元素返回空数组（调用方按“成键数即价态”处理）。 */
export function getValenceStates(symbol: string): ValenceState[] {
  return VALENCE_STATES[symbol] ?? [];
}
