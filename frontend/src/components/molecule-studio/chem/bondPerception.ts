/**
 * 成键推断：
 * 1. 连接关系：两原子距离 ≤ 共价半径之和 + 容差即视为成键（按“相对距离”从短到长接受，
 *    并限制每种元素的最大成键数，H 只能连一个原子）。
 * 2. 键级：在连接关系上按常见价态与总电荷分配单、双、三键；
 *    多种分配方式等价时优先让较短的键成为多重键。
 * 失败时退回全部单键，并给出中文提示。
 */
import { getElement, getValenceStates, type ValenceState } from './elements';
import { distance, type BondOrder, type MolBond, type Vec3 } from './model';

/** 成键距离容差（Å）。开发阶段用示例分子校准过：N₂、水、苯、乙炔、硝基甲烷等。 */
export const BOND_TOLERANCE = 0.45;
/** 小于该距离（Å）的两个原子视为重叠，不连键。 */
export const MIN_BOND_DISTANCE = 0.4;
/** 原子数超过该值时不做价态组合搜索，避免界面卡顿。 */
const STATE_SEARCH_MAX_ATOMS = 300;
/** 深度优先搜索的总步数上限。 */
const MAX_SOLVER_STEPS = 200_000;

const MAX_NEIGHBOURS: Record<string, number> = {
  H: 1, F: 1, Cl: 1, Br: 1, I: 1, O: 3, N: 4, C: 4, B: 4,
  Si: 6, P: 6, S: 6, Se: 6, As: 6,
};
const DEFAULT_MAX_NEIGHBOURS = 8;

function radiusOf(symbol: string): number {
  return getElement(symbol)?.covalentRadius ?? 1.5;
}

/** 两个元素之间的成键距离上限（Å）。 */
export function bondCutoff(e1: string, e2: string): number {
  return radiusOf(e1) + radiusOf(e2) + BOND_TOLERANCE;
}

export function isWithinBondDistance(e1: string, e2: string, d: number): boolean {
  return d >= MIN_BOND_DISTANCE && d <= bondCutoff(e1, e2);
}

export interface ConnectivityResult {
  pairs: Array<[number, number]>;
  warnings: string[];
}

export function perceiveConnectivity(
  elements: readonly string[],
  coords: readonly Vec3[],
): ConnectivityResult {
  const n = elements.length;
  const radii = elements.map(radiusOf);
  const candidates: Array<{ a: number; b: number; ratio: number }> = [];
  let overlapping = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = distance(coords[i], coords[j]);
      if (d < MIN_BOND_DISTANCE) {
        overlapping++;
        continue;
      }
      if (d <= radii[i] + radii[j] + BOND_TOLERANCE) {
        candidates.push({ a: i, b: j, ratio: d / (radii[i] + radii[j]) });
      }
    }
  }
  candidates.sort((x, y) => x.ratio - y.ratio);
  const degree = new Array<number>(n).fill(0);
  const maxOf = (i: number) => MAX_NEIGHBOURS[elements[i]] ?? DEFAULT_MAX_NEIGHBOURS;
  const pairs: Array<[number, number]> = [];
  for (const c of candidates) {
    if (degree[c.a] >= maxOf(c.a) || degree[c.b] >= maxOf(c.b)) continue;
    degree[c.a]++;
    degree[c.b]++;
    pairs.push([c.a, c.b]);
  }
  const warnings: string[] = [];
  if (overlapping > 0) {
    warnings.push(`有 ${overlapping} 对原子的距离小于 ${MIN_BOND_DISTANCE} Å，可能是重复原子，它们之间不连键。`);
  }
  return { pairs, warnings };
}

/** 参与键级分配的一根键。fixed：文件已给定键级；free：可升为双/三键；aromatic：芳香键，至多升为双键。 */
export interface BondSpec {
  a: number;
  b: number;
  order: BondOrder;
  kind: 'fixed' | 'free' | 'aromatic';
}

export interface AssignOptions {
  totalCharge: number;
  /** 允许的未成对电子数（自旋多重度 − 1） */
  unpairedElectrons: number;
  /** 文件给出的形式电荷；不提供时由算法推断 */
  presetCharges?: readonly number[];
  /** 有坐标时，等价方案中优先让较短的键成为多重键 */
  coords?: readonly Vec3[];
}

export type AssignStatus = 'ok' | 'charge-mismatch' | 'fallback';

export interface AssignResult {
  status: AssignStatus;
  bonds: MolBond[];
  charges: number[];
  radicals: number[];
  warnings: string[];
}

interface SolverState {
  n: number;
  adj: number[][];
  ea: number[];
  eb: number[];
  cap: number[];
  inc: number[];
  pref: number[];
  u: number[];
  rad: number[];
  budget: number;
  steps: { count: number; aborted: boolean };
}

function otherEnd(s: SolverState, e: number, i: number): number {
  return s.ea[e] === i ? s.eb[e] : s.ea[e];
}

/** 深度优先：每次挑可选键最少的不饱和原子，依次尝试给它的键升级。 */
function solve(s: SolverState): boolean {
  if (++s.steps.count > MAX_SOLVER_STEPS) {
    s.steps.aborted = true;
    return false;
  }
  let pick = -1;
  let pickOpts: number[] = [];
  let stuck = 0;
  for (let i = 0; i < s.n; i++) {
    if (s.u[i] <= 0) continue;
    const opts: number[] = [];
    for (const e of s.adj[i]) {
      if (s.inc[e] < s.cap[e] && s.u[otherEnd(s, e, i)] > 0) opts.push(e);
    }
    if (opts.length === 0) {
      stuck += s.u[i];
      continue;
    }
    if (pick === -1 || opts.length < pickOpts.length) {
      pick = i;
      pickOpts = opts;
    }
  }
  if (stuck > s.budget) return false;
  if (pick === -1) return true;
  pickOpts.sort((x, y) => s.pref[x] - s.pref[y]);
  for (const e of pickOpts) {
    const j = otherEnd(s, e, pick);
    s.inc[e]++;
    s.u[pick]--;
    s.u[j]--;
    if (solve(s)) return true;
    s.inc[e]--;
    s.u[pick]++;
    s.u[j]++;
    if (s.steps.aborted) return false;
  }
  if (s.budget > 0) {
    s.u[pick]--;
    s.rad[pick]++;
    s.budget--;
    if (solve(s)) return true;
    s.u[pick]++;
    s.rad[pick]--;
    s.budget++;
  }
  return false;
}

/** 按价态与总电荷给连接关系分配键级。 */
export function assignBondOrders(
  elements: readonly string[],
  specs: readonly BondSpec[],
  opts: AssignOptions,
): AssignResult {
  const n = elements.length;
  const adj: number[][] = Array.from({ length: n }, () => []);
  const bondSum = new Array<number>(n).fill(0);
  const hasFree = new Array<boolean>(n).fill(false);
  const hasAromatic = new Array<boolean>(n).fill(false);
  specs.forEach((sp, e) => {
    adj[sp.a].push(e);
    adj[sp.b].push(e);
    bondSum[sp.a] += sp.order;
    bondSum[sp.b] += sp.order;
    if (sp.kind !== 'fixed') {
      hasFree[sp.a] = hasFree[sp.b] = true;
    }
    if (sp.kind === 'aromatic') {
      hasAromatic[sp.a] = hasAromatic[sp.b] = true;
    }
  });
  // 孤立原子（离子、单原子）也参与价态选择
  for (let i = 0; i < n; i++) if (adj[i].length === 0 && opts.presetCharges === undefined) hasFree[i] = true;

  const states: ValenceState[][] = elements.map((el, i) => {
    const preset = opts.presetCharges?.[i];
    let list = getValenceStates(el).filter((st) => st.valence >= bondSum[i]);
    if (preset !== undefined) list = list.filter((st) => st.charge === preset);
    if (list.length === 0) list = [{ valence: bondSum[i], charge: preset ?? 0 }];
    return list;
  });

  const pref = specs.map((sp) => {
    if (!opts.coords) return 1;
    const d = distance(opts.coords[sp.a], opts.coords[sp.b]);
    return d / (radiusOf(elements[sp.a]) + radiusOf(elements[sp.b]));
  });
  const cap = specs.map((sp) => (sp.kind === 'fixed' ? 0 : sp.kind === 'aromatic' ? 2 - sp.order : 3 - sp.order));
  const steps = { count: 0, aborted: false };

  const evaluate = (choice: readonly number[]) => {
    const u = elements.map((_, i) => {
      if (!hasFree[i]) return 0;
      const room = states[i][choice[i]].valence - bondSum[i];
      return hasAromatic[i] ? Math.min(room, 1) : room;
    });
    const s: SolverState = {
      n,
      adj,
      ea: specs.map((sp) => sp.a),
      eb: specs.map((sp) => sp.b),
      cap,
      inc: new Array<number>(specs.length).fill(0),
      pref,
      u,
      rad: new Array<number>(n).fill(0),
      budget: Math.max(0, opts.unpairedElectrons),
      steps,
    };
    if (!solve(s)) return null;
    return {
      bonds: specs.map((sp, e) => ({ a: sp.a, b: sp.b, order: (sp.order + s.inc[e]) as BondOrder })),
      charges: elements.map((_, i) => states[i][choice[i]].charge),
      radicals: elements.map((_, i) => s.rad[i] + Math.max(0, s.u[i])),
    };
  };

  const base = new Array<number>(n).fill(0);
  const baseCharge = elements.reduce((sum, _, i) => sum + states[i][0].charge, 0);
  const flexibleAll = elements.map((_, i) => i).filter((i) => hasFree[i] && states[i].length > 1);
  // 先只改杂原子的价态，不行再把碳也算进来（当前碳只有一种价态，留作扩展）
  const flexibleHetero = flexibleAll.filter((i) => elements[i] !== 'C');
  const canSearch = n <= STATE_SEARCH_MAX_ATOMS;

  const search = (flexible: number[], maxK: number, requireCharge: boolean) => {
    for (let k = 0; k <= maxK; k++) {
      if (k > 0 && !canSearch) break;
      const found = searchK(flexible, k, requireCharge);
      if (found) return found;
      if (steps.aborted) return null;
    }
    return null;
  };

  const searchK = (flexible: number[], k: number, requireCharge: boolean) => {
    if (k === 0) {
      if (requireCharge && baseCharge !== opts.totalCharge) return null;
      return evaluate(base);
    }
    const combo: number[] = [];
    const choice = base.slice();
    const pickAtoms = (start: number): ReturnType<typeof evaluate> => {
      if (combo.length === k) return pickStates(0, baseCharge);
      for (let p = start; p < flexible.length; p++) {
        combo.push(flexible[p]);
        const r = pickAtoms(p + 1);
        if (r) return r;
        combo.pop();
        if (steps.aborted) return null;
      }
      return null;
    };
    const pickStates = (idx: number, charge: number): ReturnType<typeof evaluate> => {
      if (idx === combo.length) {
        if (requireCharge && charge !== opts.totalCharge) return null;
        return evaluate(choice);
      }
      const atom = combo[idx];
      for (let st = 1; st < states[atom].length; st++) {
        choice[atom] = st;
        const r = pickStates(idx + 1, charge - states[atom][0].charge + states[atom][st].charge);
        if (r) {
          return r;
        }
        if (steps.aborted) break;
      }
      choice[atom] = 0;
      return null;
    };
    return pickAtoms(0);
  };

  const warnings: string[] = [];
  let found = search(flexibleHetero, 3, true);
  if (!found && flexibleAll.length !== flexibleHetero.length) found = search(flexibleAll, 3, true);
  if (found) return { status: 'ok', ...found, warnings };

  found = search(flexibleAll, 2, false);
  if (found) {
    const sum = found.charges.reduce((a, b) => a + b, 0);
    warnings.push(
      `按常见价态推断出的形式电荷之和为 ${formatSigned(sum)}，与设置的总电荷 ${formatSigned(opts.totalCharge)} 不一致，请检查总电荷。`,
    );
    return { status: 'charge-mismatch', ...found, warnings };
  }

  warnings.push(
    steps.aborted
      ? '体系较复杂，键级推断超出计算上限，已按单键显示。'
      : '无法按常见价态确定键级，已按单键显示。请检查总电荷与自旋多重度，或结构中是否缺少氢原子。',
  );
  return {
    status: 'fallback',
    bonds: specs.map((sp) => ({ a: sp.a, b: sp.b, order: sp.order })),
    charges: elements.map((_, i) => opts.presetCharges?.[i] ?? 0),
    radicals: new Array<number>(n).fill(0),
    warnings,
  };
}

export function formatSigned(v: number): string {
  return v > 0 ? `+${v}` : String(v);
}

export interface PerceiveOptions {
  totalCharge: number;
  multiplicity: number;
  /** 已知连接关系（如 PDB 的 CONECT）；不提供时按距离推断 */
  connectivity?: Array<[number, number]>;
}

export interface PerceiveResult extends AssignResult {
  /** 连接关系来自距离推断时为 true */
  connectivityPerceived: boolean;
}

/** 从坐标推断全部化学键（连接关系 + 键级）。 */
export function perceiveBonds(
  elements: readonly string[],
  coords: readonly Vec3[],
  opts: PerceiveOptions,
): PerceiveResult {
  const warnings: string[] = [];
  let pairs = opts.connectivity;
  if (!pairs) {
    const conn = perceiveConnectivity(elements, coords);
    pairs = conn.pairs;
    warnings.push(...conn.warnings);
  }
  const specs: BondSpec[] = pairs.map(([a, b]) => ({ a, b, order: 1, kind: 'free' }));
  const result = assignBondOrders(elements, specs, {
    totalCharge: opts.totalCharge,
    unpairedElectrons: Math.max(0, opts.multiplicity - 1),
    coords,
  });
  return {
    ...result,
    warnings: [...warnings, ...result.warnings],
    connectivityPerceived: !opts.connectivity,
  };
}
