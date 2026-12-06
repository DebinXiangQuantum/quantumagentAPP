/**
 * QCL 的原子字符串（qcl.Molecule 的 atoms 参数）。
 * QCL 把它交给 PySCF 的 format_atom 解析（见 Qchemflow 仓库 src/chemflow/domains/paths.py），
 * 这里按同样的规则在浏览器内解析：
 * - 原子之间用“;”或换行分隔，“,”和制表符视同空格，以“#”开头的行是注释；
 * - 第一行有 4 个及以上的字段时为笛卡尔坐标“元素 x y z”，否则为 Z-matrix 内坐标；
 * - 单位为 angstrom（也可写 ang / a）或 bohr；
 * - “ghost-H” 等幽灵原子只有基函数、没有原子核与电子，结构预览中不显示。
 */
import { normalizeElementSymbol } from '../chem/elements';
import type { MolAtom, Vec3 } from '../chem/model';

/** 玻尔半径（Å，CODATA 2018），与 chemflow 使用的 scipy 常数一致。 */
export const BOHR_IN_ANGSTROM = 0.529177210903;

export type QclUnit = 'angstrom' | 'bohr';

/** 与 chemflow.domains.paths.coordinates 一致：只接受 angstrom / ang / a / bohr（不区分大小写）。 */
export function normalizeUnit(raw: string): QclUnit | null {
  const u = raw.trim().toLowerCase();
  if (u === 'angstrom' || u === 'ang' || u === 'a') return 'angstrom';
  if (u === 'bohr') return 'bohr';
  return null;
}

export interface AtomStringResult {
  atoms: MolAtom[];
  /** 坐标统一换算为 Å */
  coords: Vec3[];
  /** 被忽略的幽灵原子个数 */
  ghosts: number;
}

export class AtomStringError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AtomStringError';
  }
}

const GHOST_PREFIX = /^(ghost[-_.]|x-)/i;

function toNumber(raw: string): number {
  const s = raw.trim();
  if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)) return NaN;
  return Number(s);
}

interface Symbol {
  element: string;
  ghost: boolean;
}

function readSymbol(raw: string, entry: number): Symbol {
  const ghost = GHOST_PREFIX.test(raw);
  const bare = ghost ? raw.replace(GHOST_PREFIX, '') : raw;
  const element = normalizeElementSymbol(bare);
  if (!element) throw new AtomStringError(`第 ${entry} 个原子：无法识别的元素“${raw}”。`);
  return { element, ghost };
}

/* ---------------- 向量运算 ---------------- */
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => scale(a, 1 / norm(a));

/**
 * 内坐标 → 笛卡尔坐标（NeRF 方法）：新原子 D 与 A 成键（键长 r），
 * 键角 D-A-B 为 theta，二面角 D-A-B-C 为 phi（IUPAC 约定）。
 */
function placeAtom(a: Vec3, b: Vec3, c: Vec3, r: number, thetaDeg: number, phiDeg: number): Vec3 {
  const theta = (thetaDeg * Math.PI) / 180;
  const phi = (phiDeg * Math.PI) / 180;
  const bc = unit(sub(a, b));
  let n = cross(sub(b, c), bc);
  if (norm(n) < 1e-8) n = cross(bc, Math.abs(bc[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
  n = unit(n);
  const m = cross(n, bc);
  const dx = -r * Math.cos(theta);
  const dy = r * Math.sin(theta) * Math.cos(phi);
  const dz = r * Math.sin(theta) * Math.sin(phi);
  return add(a, add(scale(bc, dx), add(scale(m, dy), scale(n, dz))));
}

function parseZMatrix(entries: string[]): { symbols: Symbol[]; coords: Vec3[] } {
  const symbols: Symbol[] = [];
  const coords: Vec3[] = [];
  const ref = (raw: string, entry: number): number => {
    const i = Number(raw);
    if (!Number.isInteger(i) || i < 1 || i > coords.length) {
      throw new AtomStringError(`Z-matrix 第 ${entry} 行：引用的原子编号“${raw}”不存在（编号从 1 开始，只能引用前面的原子）。`);
    }
    return i - 1;
  };
  const value = (raw: string, entry: number, what: string): number => {
    const v = toNumber(raw);
    if (!Number.isFinite(v)) throw new AtomStringError(`Z-matrix 第 ${entry} 行：${what}“${raw}”不是有效数字。`);
    return v;
  };
  entries.forEach((line, k) => {
    const entry = k + 1;
    const tok = line.split(/\s+/);
    const expected = k === 0 ? 1 : k === 1 ? 3 : k === 2 ? 5 : 7;
    if (tok.length < expected) {
      throw new AtomStringError(
        `Z-matrix 第 ${entry} 行应有 ${expected} 个字段（元素${k >= 1 ? '、成键原子、键长' : ''}${k >= 2 ? '、键角原子、键角' : ''}${k >= 3 ? '、二面角原子、二面角' : ''}），实际是“${line}”。`,
      );
    }
    symbols.push(readSymbol(tok[0], entry));
    if (k === 0) {
      coords.push([0, 0, 0]);
      return;
    }
    const a = ref(tok[1], entry);
    const r = value(tok[2], entry, '键长');
    if (r <= 0) throw new AtomStringError(`Z-matrix 第 ${entry} 行：键长必须大于 0。`);
    if (k === 1) {
      coords.push(add(coords[a], [0, 0, r]));
      return;
    }
    const b = ref(tok[3], entry);
    const theta = value(tok[4], entry, '键角');
    if (a === b) throw new AtomStringError(`Z-matrix 第 ${entry} 行：成键原子与键角原子不能相同。`);
    if (k === 2) {
      const axis = unit(sub(coords[a], coords[b]));
      const helper: Vec3 = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      coords.push(placeAtom(coords[a], coords[b], add(coords[b], helper), r, theta, 0));
      return;
    }
    const c = ref(tok[5], entry);
    const phi = value(tok[6], entry, '二面角');
    if (new Set([a, b, c]).size !== 3) {
      throw new AtomStringError(`Z-matrix 第 ${entry} 行：成键、键角、二面角引用的原子必须互不相同。`);
    }
    coords.push(placeAtom(coords[a], coords[b], coords[c], r, theta, phi));
  });
  return { symbols, coords };
}

/** 解析 QCL / PySCF 原子字符串；格式错误时抛出带中文说明的 AtomStringError。 */
export function parseAtomString(text: string, unitName: QclUnit = 'angstrom'): AtomStringResult {
  const entries = text
    .replace(/;/g, '\n')
    .replace(/,/g, ' ')
    .replace(/\t/g, ' ')
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s !== '' && !s.startsWith('#'));
  if (entries.length === 0) throw new AtomStringError('原子字符串是空的。');

  let symbols: Symbol[];
  let coords: Vec3[];
  if (entries[0].split(/\s+/).length >= 4) {
    symbols = [];
    coords = [];
    entries.forEach((line, k) => {
      const tok = line.split(/\s+/);
      if (tok.length < 4) {
        throw new AtomStringError(`第 ${k + 1} 个原子“${line}”应写成“元素 x y z”。`);
      }
      symbols.push(readSymbol(tok[0], k + 1));
      const xyz = tok.slice(1, 4).map(toNumber);
      if (!xyz.every(Number.isFinite)) {
        throw new AtomStringError(`第 ${k + 1} 个原子“${line}”的坐标不是有效数字。`);
      }
      coords.push([xyz[0], xyz[1], xyz[2]]);
    });
  } else {
    ({ symbols, coords } = parseZMatrix(entries));
  }

  const factor = unitName === 'bohr' ? BOHR_IN_ANGSTROM : 1;
  const atoms: MolAtom[] = [];
  const out: Vec3[] = [];
  let ghosts = 0;
  symbols.forEach((s, i) => {
    if (s.ghost) {
      ghosts++;
      return;
    }
    atoms.push({ element: s.element, charge: 0, radical: 0 });
    out.push(scale(coords[i], factor));
  });
  if (atoms.length === 0) throw new AtomStringError('原子字符串里只有幽灵原子，没有真实原子。');
  return { atoms, coords: out, ghosts };
}
