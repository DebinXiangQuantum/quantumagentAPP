/**
 * QCL（指数起源的量子化学编程语言，Python 内嵌）静态解析。
 *
 * 依据 Qchemflow 仓库（github.com/DebinXiangQuantum/Qchemflow）中的定义：
 * - qcl.Molecule(atoms, basis, charge=0, spin=0, unit="angstrom")，basis 必填；
 *   spin 是未成对电子数（2S），自旋多重度 = spin + 1；
 * - @qcl.workflow 修饰的函数经 plan = f.compile(*args, **kwargs) 编译，参数按位置/名称传入；
 * - atoms 字符串按 PySCF 规则解析（见 atoms.ts）。
 *
 * 只读取代码文本，绝不执行代码、不发出网络请求。
 * 能静态确定的取值来源：字面量、f-string、模块级常量、workflow 参数的 compile() 实参或默认值、
 * for 循环遍历的序列（含 enumerate）、argparse 的 default。
 */
import type { SyntaxNode } from '@lezer/common';
import { parser as pythonParser } from '@lezer/python';
import { atomicNumber, hillFormula } from '../chem/model';
import type { ParsedStructure } from '../chem/parsers/types';
import { normalizeUnit, parseAtomString, type QclUnit } from './atoms';
import {
  asConstNumber,
  asConstString,
  callArgs,
  children,
  constNum,
  Evaluator,
  meaningful,
  paramNum,
  paramsOf,
  renderString,
  Scope,
  UNKNOWN,
  type PyVal,
} from './pyStatic';

export interface QclParameter {
  name: string;
  /** 默认值：compile() 实参、函数默认值或循环序列的第一个值；无法确定时为 null */
  defaultValue: number | null;
  /** 取值来自一个序列（for 循环）时的全部候选值 */
  values?: number[];
  source: 'compile' | 'default' | 'loop' | 'unknown';
  line: number;
}

export interface QclDiagnostic {
  line: number;
  severity: 'error' | 'warning' | 'info';
  message: string;
}

export interface QclMolecule {
  id: string;
  line: number;
  /** 赋值目标的变量名，如 molecule = qcl.Molecule(...)；没有时为 null */
  variable: string | null;
  basis: string | null;
  charge: number;
  /** 未成对电子数 2S；自旋多重度 = spin + 1 */
  spin: number;
  unit: QclUnit;
  /** 原子坐标用到的参数名 */
  parameters: string[];
  /** 按当前参数取值展开后的原子字符串 */
  atomsText: string | null;
  structure: ParsedStructure | null;
  formula: string | null;
}

export interface QclParseResult {
  molecules: QclMolecule[];
  parameters: QclParameter[];
  diagnostics: QclDiagnostic[];
}

/* ---------------- 静态分析（与参数取值无关，按源码缓存） ---------------- */

interface MoleculeDef {
  id: string;
  from: number;
  line: number;
  variable: string | null;
  hasAtoms: boolean;
  atoms: PyVal;
  hasBasis: boolean;
  basis: PyVal | null;
  charge: PyVal | null;
  spin: PyVal | null;
  unit: PyVal | null;
  starred: boolean;
}

interface WorkflowParam {
  name: string;
  defaultNode: SyntaxNode | null;
  star: boolean;
}

interface WorkflowDef {
  name: string;
  line: number;
  params: WorkflowParam[];
  body: SyntaxNode | null;
  binding?: { positional: PyVal[]; keywords: Map<string, PyVal> };
}

interface Analysis {
  defs: MoleculeDef[];
  params: Map<string, QclParameter>;
  diagnostics: QclDiagnostic[];
  empty: boolean;
}

const GEOMETRY_EDITS = new Set(['set_bond', 'set_angle', 'set_dihedral', 'set_separation', 'ghost', 'cleave']);

function lineIndex(src: string): (pos: number) => number {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) starts.push(i + 1);
  return (pos) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

function analyze(src: string): Analysis {
  const diagnostics: QclDiagnostic[] = [];
  const params = new Map<string, QclParameter>();
  const defs = new Map<number, MoleculeDef>();
  if (src.trim() === '') return { defs: [], params, diagnostics, empty: true };

  const tree = pythonParser.parse(src);
  const lineOf = lineIndex(src);
  const text = (n: SyntaxNode) => src.slice(n.from, n.to);
  const diag = (pos: number, severity: QclDiagnostic['severity'], message: string) =>
    diagnostics.push({ line: lineOf(pos), severity, message });

  // 语法错误（Lezer 会尽量恢复，继续解析其余部分）
  const errorLines = new Set<number>();
  tree.iterate({
    enter: (n) => {
      if (n.type.isError && errorLines.size < 3) {
        const line = lineOf(n.from);
        if (!errorLines.has(line)) {
          errorLines.add(line);
          diagnostics.push({ line, severity: 'error', message: '这里有语法错误，解析结果可能不完整。' });
        }
      }
    },
  });

  // import：识别 qcl 的别名与 from qcl import Molecule / workflow
  const qclAliases = new Set(['qcl']);
  const moleculeNames = new Set<string>();
  const workflowNames = new Set<string>();
  tree.iterate({
    enter: (n) => {
      if (n.name !== 'ImportStatement') return;
      const stmt = text(n.node).replace(/[()\\\n]/g, ' ');
      const plain = /^\s*import\s+(.+)$/.exec(stmt);
      const from = /^\s*from\s+([\w.]+)\s+import\s+(.+)$/.exec(stmt);
      if (from && from[1] === 'qcl') {
        for (const item of from[2].split(',')) {
          const m = /^\s*([\w*]+)(?:\s+as\s+(\w+))?\s*$/.exec(item);
          if (!m) continue;
          if (m[1] === '*') {
            moleculeNames.add('Molecule');
            workflowNames.add('workflow');
          } else if (m[1] === 'Molecule') moleculeNames.add(m[2] ?? 'Molecule');
          else if (m[1] === 'workflow') workflowNames.add(m[2] ?? 'workflow');
        }
      } else if (plain) {
        for (const item of plain[1].split(',')) {
          const m = /^\s*([\w.]+)(?:\s+as\s+(\w+))?\s*$/.exec(item);
          if (m && m[1] === 'qcl') qclAliases.add(m[2] ?? 'qcl');
        }
      }
    },
  });

  const isMoleculeCallee = (callee: SyntaxNode): boolean => {
    if (callee.name === 'VariableName') return moleculeNames.has(text(callee));
    if (callee.name !== 'MemberExpression') return false;
    const cs = children(callee);
    return (
      cs.length === 3 &&
      cs[0].name === 'VariableName' &&
      qclAliases.has(text(cs[0])) &&
      text(cs[2]) === 'Molecule'
    );
  };

  const isWorkflowDecorator = (dec: SyntaxNode): boolean => {
    const name = text(dec).replace(/^@/, '').replace(/\(.*$/s, '').replace(/\s+/g, '');
    if (workflowNames.has(name)) return true;
    const dot = name.lastIndexOf('.');
    return dot > 0 && qclAliases.has(name.slice(0, dot)) && name.slice(dot + 1) === 'workflow';
  };

  // workflow 定义
  const workflows: WorkflowDef[] = [];
  for (const st of children(tree.topNode)) {
    if (st.name !== 'DecoratedStatement') continue;
    const decorators = children(st).filter((c) => c.name === 'Decorator');
    const fn = children(st).find((c) => c.name === 'FunctionDefinition');
    if (!fn || !decorators.some(isWorkflowDecorator)) continue;
    const fcs = children(fn);
    const nameNode = fcs.find((c) => c.name === 'VariableName');
    const paramList = fcs.find((c) => c.name === 'ParamList');
    const wfParams: WorkflowParam[] = [];
    if (paramList) {
      const pcs = children(paramList);
      let star = false;
      for (let i = 0; i < pcs.length; i++) {
        const c = pcs[i];
        const t = text(c);
        if (c.name === 'VariableName') {
          wfParams.push({ name: t, defaultNode: null, star });
          star = false;
        } else if (c.name === 'AssignOp') {
          const value = pcs.slice(i + 1).find((x) => !['TypeDef', ',', ')'].includes(x.name));
          if (value && wfParams.length > 0) wfParams[wfParams.length - 1].defaultNode = value;
        } else if (t === '*' || t === '**') {
          star = true;
        }
      }
    }
    workflows.push({
      name: nameNode ? text(nameNode) : '',
      line: lineOf(fn.from),
      params: wfParams,
      body: fcs.find((c) => c.name === 'Body') ?? null,
    });
  }
  const workflowByName = new Map(workflows.map((w) => [w.name, w]));

  const registerParam = (p: QclParameter) => {
    if (!params.has(p.name)) params.set(p.name, p);
  };

  const argDefaults = new Map<string, PyVal>();

  const assignTargetName = (call: SyntaxNode): string | null => {
    const parent = call.parent;
    if (!parent || parent.name !== 'AssignStatement') return null;
    const cs = children(parent);
    if (cs[cs.length - 1].from !== call.from) return null;
    return cs[0].name === 'VariableName' ? text(cs[0]) : null;
  };

  // 先声明：下面的钩子与 registerMolecule 都在 evaluator 创建之后才会被调用
  let evaluator: Evaluator;

  const registerMolecule = (node: SyntaxNode, argList: SyntaxNode | null, scope: Scope): PyVal => {
    const existing = defs.get(node.from);
    if (existing) return { t: 'molecule', id: existing.id };
    const a = callArgs(argList, src);
    const pick = (index: number, key: string): SyntaxNode | null => a.keywords.get(key) ?? a.positional[index] ?? null;
    const atomsNode = pick(0, 'atoms');
    const basisNode = pick(1, 'basis');
    const chargeNode = pick(2, 'charge');
    const spinNode = pick(3, 'spin');
    const unitNode = pick(4, 'unit');
    const def: MoleculeDef = {
      id: `m${node.from}`,
      from: node.from,
      line: lineOf(node.from),
      variable: assignTargetName(node),
      hasAtoms: !!atomsNode,
      atoms: atomsNode ? evaluator.eval(atomsNode, scope) : UNKNOWN,
      hasBasis: !!basisNode,
      basis: basisNode ? evaluator.eval(basisNode, scope) : null,
      charge: chargeNode ? evaluator.eval(chargeNode, scope) : null,
      spin: spinNode ? evaluator.eval(spinNode, scope) : null,
      unit: unitNode ? evaluator.eval(unitNode, scope) : null,
      starred: a.starred,
    };
    defs.set(node.from, def);
    return { t: 'molecule', id: def.id };
  };

  const reportedEdits = new Set<number>();

  evaluator = new Evaluator(src, {
    call(node, scope) {
      const cs = children(node);
      const callee = cs[0];
      const argList = cs.find((c) => c.name === 'ArgList') ?? null;
      if (!callee) return undefined;
      if (isMoleculeCallee(callee)) return registerMolecule(node, argList, scope);
      if (callee.name !== 'MemberExpression') return undefined;
      const mcs = children(callee);
      const obj = mcs[0];
      const prop = text(mcs[mcs.length - 1]);
      if (prop === 'compile' && obj.name === 'VariableName' && workflowByName.has(text(obj))) {
        const wf = workflowByName.get(text(obj))!;
        const a = callArgs(argList, src);
        const positional = a.positional.map((p) => evaluator.eval(p, scope));
        const keywords = new Map([...a.keywords].map(([k, v]) => [k, evaluator.eval(v, scope)] as const));
        if (!wf.binding && !a.starred) wf.binding = { positional, keywords };
        return UNKNOWN;
      }
      if (prop === 'add_argument') {
        const a = callArgs(argList, src);
        const flags = a.positional.map((p) => asConstString(evaluator.eval(p, scope)));
        const destNode = a.keywords.get('dest');
        let dest = destNode ? asConstString(evaluator.eval(destNode, scope)) : null;
        if (!dest) {
          const flag = flags.find((f) => f?.startsWith('--')) ?? flags[0];
          if (flag) dest = flag.replace(/^-+/, '').replace(/-/g, '_');
        }
        const def = a.keywords.get('default');
        if (dest && def) argDefaults.set(dest, evaluator.eval(def, scope));
        return UNKNOWN;
      }
      if (prop === 'parse_args') return { t: 'ns', name: 'args', fields: new Map(argDefaults) };
      if (GEOMETRY_EDITS.has(prop) && !reportedEdits.has(node.from)) {
        reportedEdits.add(node.from);
        callArgs(argList, src).positional.forEach((p) => evaluator.eval(p, scope));
        diag(node.from, 'info', `这里用 ${prop} 改动几何；结构预览显示改动前的分子。`);
        return UNKNOWN;
      }
      return undefined;
    },
  });

  /* ---------- 语句遍历 ---------- */

  const assign = (target: SyntaxNode, value: PyVal, scope: Scope) => {
    if (target.name === 'VariableName') {
      scope.set(text(target), value);
    } else if (target.name === 'TupleExpression' || target.name === 'ParenthesizedExpression') {
      const names = meaningful(target);
      names.forEach((n, k) => {
        if (n.name !== 'VariableName') return;
        scope.set(text(n), value.t === 'seq' && value.items.length === names.length ? value.items[k] : UNKNOWN);
      });
    }
  };

  const walkBody = (body: SyntaxNode, scope: Scope, inWorkflow: boolean) => {
    for (const st of children(body)) walkStatement(st, scope, inWorkflow);
  };

  const walkFor = (st: SyntaxNode, scope: Scope, inWorkflow: boolean) => {
    const cs = children(st);
    const inIdx = cs.findIndex((c) => c.name === 'in');
    const body = cs.find((c) => c.name === 'Body');
    if (inIdx < 0) return;
    const targetNodes = cs.slice(1, inIdx).flatMap((t) =>
      t.name === 'VariableName' ? [t] : t.name === 'TupleExpression' || t.name === 'ParenthesizedExpression' ? meaningful(t) : [],
    );
    const iterNode = cs[inIdx + 1];
    let items: PyVal[] | null = null;
    let enumerated = false;
    if (iterNode?.name === 'CallExpression') {
      const callee = children(iterNode)[0];
      if (callee?.name === 'VariableName' && text(callee) === 'enumerate') {
        enumerated = true;
        const arg = callArgs(children(iterNode).find((c) => c.name === 'ArgList') ?? null, src).positional[0];
        const seq = arg ? evaluator.eval(arg, scope) : UNKNOWN;
        items = seq.t === 'seq' ? seq.items : null;
      }
    }
    if (!enumerated && iterNode) {
      const seq = evaluator.eval(iterNode, scope);
      items = seq.t === 'seq' ? seq.items : null;
    }
    const loopScope = new Scope(scope);
    const line = lineOf(st.from);
    const bind = (nameNode: SyntaxNode, values: PyVal[] | null) => {
      if (nameNode.name !== 'VariableName') return;
      const name = text(nameNode);
      if (values && values.length > 0) {
        const nums = values.map(asConstNumber);
        if (nums.every((n) => n !== null)) {
          registerParam({ name, defaultValue: nums[0], values: nums as number[], source: 'loop', line });
          loopScope.set(name, paramNum(name));
        } else {
          // 非数值序列（分子、字符串等）：按第一个元素处理
          loopScope.set(name, values[0]);
        }
      } else {
        registerParam({ name, defaultValue: null, source: 'loop', line });
        loopScope.set(name, paramNum(name));
      }
    };
    if (enumerated && targetNodes.length === 2) {
      bind(targetNodes[0], items ? items.map((_, i) => constNum(i)) : null);
      bind(targetNodes[1], items);
    } else if (targetNodes.length === 1) {
      bind(targetNodes[0], items);
    } else {
      const k = targetNodes.length;
      const unpackable = items?.every((it) => it.t === 'seq' && it.items.length === k) ?? false;
      targetNodes.forEach((n, j) =>
        bind(n, unpackable ? items!.map((it) => (it as { t: 'seq'; items: PyVal[] }).items[j]) : null),
      );
    }
    if (body) walkBody(body, loopScope, inWorkflow);
  };

  function walkStatement(st: SyntaxNode, scope: Scope, inWorkflow: boolean): void {
    switch (st.name) {
      case 'AssignStatement': {
        const cs = children(st);
        const ops = cs.map((c, i) => (c.name === 'AssignOp' ? i : -1)).filter((i) => i >= 0);
        if (ops.length === 0) return;
        const value = evaluator.eval(cs[cs.length - 1], scope);
        let start = 0;
        for (const op of ops) {
          cs.slice(start, op)
            .filter((c) => c.name !== 'TypeDef' && c.name !== ',')
            .forEach((t) => assign(t, value, scope));
          start = op + 1;
        }
        return;
      }
      case 'UpdateStatement': {
        const cs = children(st);
        cs.slice(1).forEach((c) => evaluator.eval(c, scope));
        if (cs[0]?.name === 'VariableName') scope.set(text(cs[0]), UNKNOWN);
        return;
      }
      case 'ExpressionStatement':
      case 'ReturnStatement':
      case 'AssertStatement':
        meaningful(st).forEach((c) => evaluator.eval(c, scope));
        return;
      case 'IfStatement':
      case 'WhileStatement':
      case 'WithStatement':
      case 'TryStatement':
        for (const c of children(st)) {
          if (c.name === 'Body') walkBody(c, scope, inWorkflow);
          else if (c.name === 'CallExpression' || c.name === 'BinaryExpression') evaluator.eval(c, scope);
        }
        return;
      case 'ForStatement':
        walkFor(st, scope, inWorkflow);
        return;
      case 'FunctionDefinition': {
        if (!inWorkflow) return; // 模块级的普通函数：其中的分子在最后统一登记
        const fcs = children(st);
        const inner = new Scope(scope);
        const paramList = fcs.find((c) => c.name === 'ParamList');
        if (paramList) children(paramList).filter((c) => c.name === 'VariableName').forEach((p) => inner.set(text(p), UNKNOWN));
        const body = fcs.find((c) => c.name === 'Body');
        if (body) walkBody(body, inner, true);
        return;
      }
      default:
        return;
    }
  }

  // 1) 模块级语句（含 if __name__ == "__main__": 块），按顺序执行静态求值
  const moduleScope = new Scope();
  for (const st of children(tree.topNode)) walkStatement(st, moduleScope, false);

  // 2) 各 workflow：参数取 compile() 实参，其次取函数默认值
  for (const wf of workflows) {
    const scope = new Scope(moduleScope);
    wf.params.forEach((p, i) => {
      let value: PyVal | undefined;
      let source: QclParameter['source'] = 'unknown';
      if (wf.binding && !p.star) {
        value = wf.binding.keywords.get(p.name) ?? wf.binding.positional[i];
        if (value) source = 'compile';
      }
      if ((!value || value.t === 'unknown') && p.defaultNode) {
        value = evaluator.eval(p.defaultNode, moduleScope);
        source = 'default';
      }
      const v = value ?? UNKNOWN;
      const n = asConstNumber(v);
      if (n !== null) {
        registerParam({ name: p.name, defaultValue: n, source, line: wf.line });
        scope.set(p.name, paramNum(p.name));
      } else if (v.t === 'unknown') {
        registerParam({ name: p.name, defaultValue: null, source: 'unknown', line: wf.line });
        scope.set(p.name, paramNum(p.name));
      } else {
        scope.set(p.name, v);
      }
    });
    if (wf.body) walkBody(wf.body, scope, true);
  }

  // 3) 其余位置（普通函数、lambda 等）里的 qcl.Molecule：按模块作用域登记
  tree.iterate({
    enter: (n) => {
      if (n.name !== 'CallExpression' || defs.has(n.from)) return;
      const node = n.node;
      const callee = children(node)[0];
      if (callee && isMoleculeCallee(callee)) {
        registerMolecule(node, children(node).find((c) => c.name === 'ArgList') ?? null, moduleScope);
      }
    },
  });

  return {
    defs: [...defs.values()].sort((a, b) => a.from - b.from),
    params,
    diagnostics,
    empty: false,
  };
}

let cache: { src: string; analysis: Analysis } | null = null;

function analyzeCached(src: string): Analysis {
  if (cache?.src !== src) cache = { src, analysis: analyze(src) };
  return cache.analysis;
}

/* ---------------- 按参数取值展开 ---------------- */

/**
 * @param source       QCL 代码文本
 * @param paramValues  参数的当前取值（滑块）；未给出的参数用默认值
 */
export function parseQcl(source: string, paramValues: Readonly<Record<string, number>> = {}): QclParseResult {
  const analysis = analyzeCached(source);
  if (analysis.empty) return { molecules: [], parameters: [], diagnostics: [] };

  const diagnostics: QclDiagnostic[] = [...analysis.diagnostics];
  const defaults: Record<string, number> = {};
  analysis.params.forEach((p) => {
    if (p.defaultValue !== null) defaults[p.name] = p.defaultValue;
  });
  const vals: Record<string, number> = { ...defaults, ...paramValues };
  const used = new Set<string>();
  const reportedMissing = new Set<string>();

  const molecules = analysis.defs.map((def): QclMolecule => {
    const diag = (severity: QclDiagnostic['severity'], message: string) =>
      diagnostics.push({ line: def.line, severity, message });
    const parameters = [...new Set([def.atoms, def.charge, def.spin].flatMap((v) => (v ? paramsOf(v) : [])))];
    parameters.forEach((p) => used.add(p));

    const intOf = (v: PyVal | null, what: string): number => {
      if (!v) return 0;
      if (v.t === 'num' && v.e.params.every((p) => typeof vals[p] === 'number')) {
        const n = v.e.fn(vals);
        if (Number.isInteger(n)) return n;
        diag('error', `${what} 必须是整数，实际是 ${n}。`);
        return 0;
      }
      diag('warning', `${what} 无法静态确定，按 0 处理。`);
      return 0;
    };
    const charge = intOf(def.charge, '总电荷 charge');
    const spin = intOf(def.spin, 'spin（未成对电子数）');
    const basis = def.basis ? asConstString(def.basis) : null;
    const result: QclMolecule = {
      id: def.id,
      line: def.line,
      variable: def.variable,
      basis,
      charge,
      spin,
      unit: 'angstrom',
      parameters,
      atomsText: null,
      structure: null,
      formula: null,
    };

    if (def.starred) diag('warning', '参数里有 *args / **kwargs，无法静态确定这个分子。');
    if (!def.hasBasis) diag('warning', '缺少基组 basis：QCL 要求必填，运行时会报错。');
    else if (basis === null) diag('info', '基组无法静态确定。');

    if (def.unit) {
      const raw = asConstString(def.unit);
      const unit = raw !== null ? normalizeUnit(raw) : null;
      if (!unit) {
        diag('error', `unit 只能是 angstrom（ang、a）或 bohr，实际是“${raw ?? '无法静态确定的值'}”。`);
        return result;
      }
      result.unit = unit;
    }

    if (!def.hasAtoms) {
      diag('error', '缺少原子参数 atoms。');
      return result;
    }
    if (def.atoms.t !== 'str') {
      const why = def.atoms.t === 'unknown' && def.atoms.why ? `（${def.atoms.why}）` : '';
      diag('warning', `无法静态确定原子坐标${why}，请把 atoms 写成字符串或 f-string。`);
      return result;
    }
    const missing = paramsOf(def.atoms).filter((p) => typeof vals[p] !== 'number');
    if (missing.length > 0) {
      const fresh = missing.filter((p) => !reportedMissing.has(p));
      fresh.forEach((p) => reportedMissing.add(p));
      if (fresh.length > 0) diag('warning', `参数 ${fresh.join('、')} 在代码里没有确定的取值，请在参数面板中填写。`);
      return result;
    }
    const atomsText = renderString(def.atoms.parts, vals);
    if (atomsText === null) {
      diag('error', '原子坐标中的数值无法计算。');
      return result;
    }
    result.atomsText = atomsText;
    try {
      const parsed = parseAtomString(atomsText, result.unit);
      if (parsed.ghosts > 0) diag('info', `已忽略 ${parsed.ghosts} 个幽灵原子（ghost-）：它们只带基函数，没有原子核与电子。`);
      const formula = hillFormula(parsed.atoms.map((a) => a.element));
      result.formula = formula;
      result.structure = {
        name: def.variable ?? formula,
        atoms: parsed.atoms,
        coords: parsed.coords,
        bonds: null,
        hasChargeInfo: false,
        is2D: false,
      };
      const electrons = parsed.atoms.reduce((s, a) => s + atomicNumber(a.element), 0) - charge;
      if (spin < 0 || spin > electrons || (electrons - spin) % 2 !== 0) {
        diag(
          'warning',
          `电子数 ${electrons} 与 spin=${spin} 不匹配（spin 是未成对电子数，应与电子数同奇偶且不超过电子数），QCL 运行时会报错。`,
        );
      }
    } catch (e) {
      diag('error', e instanceof Error ? e.message : String(e));
    }
    return result;
  });

  if (molecules.length === 0) {
    diagnostics.push({ line: 1, severity: 'info', message: '代码里没有找到 qcl.Molecule(...)。' });
  }

  const parameters = [...analysis.params.values()]
    .filter((p) => used.has(p.name))
    .sort((a, b) => a.line - b.line);

  // 同一行的同一条提示只保留一次
  const seen = new Set<string>();
  const unique = diagnostics.filter((d) => {
    const key = `${d.line}|${d.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  unique.sort((a, b) => a.line - b.line);
  return { molecules, parameters, diagnostics: unique };
}
