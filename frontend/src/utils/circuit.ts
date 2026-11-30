/**
 * circuit.ts —— 量子线路布局纯函数（design.md §6.1 v1.5 / ARCHITECTURE §6 约束）。
 *
 * 职责：
 *  - 防御式解析 circuit payload（qubits/operations 畸形一律降级）；
 *  - 越界/畸形门丢弃并计数（dropped），渲染层据此提示；
 *  - v1.5 params：有限数值数组保留（畸形滤除，空则 undefined——渲染层退化门名）；
 *  - v1.5 测量后防御：某比特 MEASURE 之后仍作用该比特（targets ∪ controls）
 *    的操作剔除并计入 droppedAfterMeasure（含于 dropped）——后端校验是第一道
 *    闸，此处为渲染层兜底（真实反馈：测量后接 CNOT 属非法线路）；
 *  - 列压缩贪心：门占用 targets ∪ controls 的 qubit 集合，寻找第一个
 *    无 qubit 冲突的列，否则新开列 —— 保证无空列；
 *  - >32 qubits 截断（display 只保留前 32 行）。
 * 失败行为：载荷不合法 → ok:false（组件渲染提示，不崩溃）。
 */
import type { CircuitOperation } from '../types/domain';
import { TOKENS } from '../styles/tokens';

export interface PlacedOp {
  op: CircuitOperation;
  column: number;
}

export interface CircuitLayoutResult {
  ok: boolean;
  /** 展示的 qubit 数（≤ maxQubits） */
  qubits: number;
  /** 载荷声明的原始 qubit 数 */
  totalQubits: number;
  truncated: boolean;
  columns: number;
  placed: PlacedOp[];
  dropped: number;
  /** v1.5：因“测量后仍作用该比特”被剔除的操作数（含于 dropped） */
  droppedAfterMeasure: number;
}

export const MAX_QUBITS = TOKENS.circuit.maxQubits; // 32

function isInt(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n);
}

/** 受控门：双 targets 且无 controls 的旧写法可确定推断首项为控制位。 */
const CONTROL_INFER_GATES = new Set([
  'CNOT', 'CX', 'CY', 'CZ', 'CRX', 'CRY', 'CRZ', 'CP',
]);

/**
 * 单个 op 的防御式校验（返回 null 表示丢弃）。
 * ``fallbackId`` 对应原始下标，用于修复缺失/重复 id 造成的 React key 冲突。
 */
function parseOp(
  raw: unknown,
  displayQubits: number,
  fallbackId: string,
): CircuitOperation | null {
  if (raw === null || typeof raw !== 'object') return null;
  const o = raw as Partial<CircuitOperation>;
  if (typeof o.gate !== 'string' || o.gate.length === 0) return null;
  if (!Array.isArray(o.targets) || o.targets.length === 0) return null;
  // 截断后不可见的 qubit 同样丢弃（计入 dropped）
  const inRange = (v: unknown): boolean => isInt(v) && v >= 0 && v < displayQubits;
  if (!o.targets.every(inRange)) return null;
  if (o.controls !== undefined && !Array.isArray(o.controls)) return null;
  const controls = Array.isArray(o.controls) ? [...o.controls] : [];
  if (!controls.every((c) => inRange(c))) return null;
  let gate = o.gate.trim().toUpperCase();
  let targets = [...o.targets];
  if (CONTROL_INFER_GATES.has(gate) && targets.length === 2 && controls.length === 0) {
    controls.push(targets[0]);
    targets = [targets[1]];
  }
  // v1.5 params：非数组/全畸形 → undefined（调用方退化显示门名）
  let finite = Array.isArray(o.params)
    ? o.params.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    : [];
  if (finite.length === 0 && typeof o.theta === 'number' && Number.isFinite(o.theta)) {
    finite = [o.theta];
  }
  return {
    id: typeof o.id === 'string' && o.id.length > 0 ? o.id : fallbackId,
    gate,
    targets,
    controls,
    ...(finite.length > 0 ? { params: finite } : {}),
  };
}

export function layoutCircuit(payload: unknown): CircuitLayoutResult {
  const fail: CircuitLayoutResult = {
    ok: false, qubits: 0, totalQubits: 0, truncated: false, columns: 0,
    placed: [], dropped: 0, droppedAfterMeasure: 0,
  };
  if (payload === null || typeof payload !== 'object') return fail;
  const p = payload as { qubits?: unknown; operations?: unknown };
  if (!isInt(p.qubits) || p.qubits < 1) return fail;
  if (!Array.isArray(p.operations)) return fail;

  const totalQubits = p.qubits;
  const truncated = totalQubits > MAX_QUBITS;
  const displayQubits = truncated ? MAX_QUBITS : totalQubits;

  const placed: PlacedOp[] = [];
  let dropped = 0;
  let droppedAfterMeasure = 0;
  const columnMasks: number[] = [];
  const usedIds = new Set<string>();
  // v1.5 测量后不变量：比特一旦 MEASURE，后续作用它的操作全部剔除
  const measuredQubits = new Set<number>();

  for (const [index, rawOp] of p.operations.entries()) {
    let fallbackId = `op-${index}`;
    let duplicate = 0;
    while (usedIds.has(fallbackId)) {
      duplicate += 1;
      fallbackId = `op-${index}-${duplicate}`;
    }
    const op = parseOp(rawOp, displayQubits, fallbackId);
    if (!op) {
      dropped += 1;
      continue;
    }
    // 显式 id 重复时同样重分配，保证 SVG/React key 唯一且稳定。
    if (usedIds.has(op.id)) {
      op.id = fallbackId;
    }
    usedIds.add(op.id);
    const touched = [...op.targets, ...(op.controls ?? [])];
    if (touched.some((q) => measuredQubits.has(q))) {
      dropped += 1;
      droppedAfterMeasure += 1;
      continue;
    }
    if (op.gate.trim().toUpperCase() === 'MEASURE') {
      for (const q of op.targets) measuredQubits.add(q);
    }
    // qubit 位掩码：targets ∪ controls
    let mask = 0;
    for (const q of touched) mask |= 1 << q;
    // 贪心列压缩：第一个无冲突的列
    let col = columnMasks.findIndex((m) => (m & mask) === 0);
    if (col === -1) {
      columnMasks.push(0);
      col = columnMasks.length - 1;
    }
    columnMasks[col] |= mask;
    placed.push({ op, column: col });
  }

  return {
    ok: true,
    qubits: displayQubits,
    totalQubits,
    truncated,
    columns: columnMasks.length,
    placed,
    dropped,
    droppedAfterMeasure,
  };
}

/** 门分类：测量 / 受控（CNOT·CZ 型）/ 两点竖线（RZZ·缺 controls 的 CZ）/ 单门方块。 */
export type GateShape = 'measure' | 'controlled' | 'twodot' | 'box';

export function gateShape(op: CircuitOperation): GateShape {
  const gate = op.gate.trim().toUpperCase();
  if (gate === 'MEASURE') return 'measure';
  if ((op.controls?.length ?? 0) > 0) return 'controlled';
  // v1.5：RZZ 契约形态（targets 恰 2、无 controls）；CZ 缺 controls 的宽容形态
  // 同样按两端实心点渲染（不画方块）
  if ((gate === 'RZZ' || gate === 'CZ') && op.targets.length >= 2) return 'twodot';
  return 'box';
}

/**
 * 旋转门角度标签：params[0] 优先，畸形时回退旧 theta；有限值显示两位小数。
 * 缺失/非有限值 → null（调用方退化为仅门名）。负角度物理合法，必须原样显示。
 */
export function angleLabelOf(op: CircuitOperation): string | null {
  const param = op.params?.[0];
  const raw = typeof param === 'number' && Number.isFinite(param) ? param : op.theta;
  // 仅畸形（非数/NaN/Inf）退化门名；**负角度物理合法**（如 UCCSD 的
  // RX(-θ/2)），必须原样显示——集成走查修订（原实现按提示词字面把负值
  // 一并退化，属实现错误）
  const v = raw;
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return v.toFixed(2);
}
