/**
 * Python 表达式的静态求值（基于 Lezer 语法树）。
 * 只计算字面量、f-string、四则运算、math 函数、元组/列表等能在不运行程序的前提下确定的值；
 * 其余一律视为“无法静态确定”。绝不执行用户代码。
 */
import type { SyntaxNode } from '@lezer/common';

/** 可能依赖参数（滑块）的数值。 */
export interface NumExpr {
  params: string[];
  fn: (vals: Readonly<Record<string, number>>) => number;
}

export type StrPart = string | { num: NumExpr; spec: string };

export type PyVal =
  | { t: 'num'; e: NumExpr }
  | { t: 'str'; parts: StrPart[] }
  | { t: 'seq'; items: PyVal[] }
  | { t: 'bool'; v: boolean }
  | { t: 'none' }
  | { t: 'ns'; name: string; fields: Map<string, PyVal> }
  | { t: 'molecule'; id: string }
  | { t: 'unknown'; why?: string };

export const UNKNOWN: PyVal = { t: 'unknown' };

export function constNum(v: number): PyVal {
  return { t: 'num', e: { params: [], fn: () => v } };
}

export function paramNum(name: string): PyVal {
  return { t: 'num', e: { params: [name], fn: (vals) => vals[name] } };
}

export function constStr(s: string): PyVal {
  return { t: 'str', parts: [s] };
}

/** 不依赖参数的数值；否则返回 null。 */
export function asConstNumber(v: PyVal): number | null {
  if (v.t === 'bool') return v.v ? 1 : 0;
  if (v.t !== 'num' || v.e.params.length > 0) return null;
  const n = v.e.fn({});
  return Number.isFinite(n) ? n : null;
}

/** 不依赖参数的字符串；否则返回 null。 */
export function asConstString(v: PyVal): string | null {
  if (v.t !== 'str' || v.parts.some((p) => typeof p !== 'string')) return null;
  return v.parts.join('');
}

/** 按 Python 格式说明（子集）格式化数字：.3f、e、g、d、% 等。 */
export function formatNumber(v: number, spec: string): string {
  const m = /^(?:.?[<>=^])?[-+ ]?#?0?\d*[,_]?(?:\.(\d+))?([eEfFgGdn%])?$/.exec(spec);
  if (!spec || !m) return pythonRepr(v);
  const precision = m[1] !== undefined ? Number(m[1]) : undefined;
  switch (m[2]) {
    case 'f':
    case 'F':
      return v.toFixed(precision ?? 6);
    case 'e':
    case 'E':
      return v.toExponential(precision ?? 6);
    case '%':
      return `${(v * 100).toFixed(precision ?? 6)}%`;
    case 'd':
    case 'n':
      return String(Math.trunc(v));
    case 'g':
    case 'G':
      return String(Number(v.toPrecision(Math.max(1, precision ?? 6))));
    default:
      return precision !== undefined ? String(Number(v.toPrecision(Math.max(1, precision)))) : pythonRepr(v);
  }
}

function pythonRepr(v: number): string {
  if (Number.isInteger(v)) return String(v);
  return String(v);
}

/** 把字符串模板按参数取值展开；缺少某个参数的取值时返回 null。 */
export function renderString(parts: StrPart[], vals: Readonly<Record<string, number>>): string | null {
  let out = '';
  for (const p of parts) {
    if (typeof p === 'string') {
      out += p;
      continue;
    }
    if (p.num.params.some((name) => typeof vals[name] !== 'number')) return null;
    const n = p.num.fn(vals);
    if (!Number.isFinite(n)) return null;
    out += formatNumber(n, p.spec);
  }
  return out;
}

export function paramsOf(v: PyVal): string[] {
  if (v.t === 'num') return v.e.params;
  if (v.t === 'str') return [...new Set(v.parts.flatMap((p) => (typeof p === 'string' ? [] : p.num.params)))];
  if (v.t === 'seq') return [...new Set(v.items.flatMap(paramsOf))];
  return [];
}

/* ---------------- 语法树工具 ---------------- */

export function children(node: SyntaxNode): SyntaxNode[] {
  const out: SyntaxNode[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) out.push(c);
  return out;
}

const PUNCT = new Set(['(', ')', '[', ']', '{', '}', ',', ':', '.', 'Comment']);

/** 去掉标点后的子节点。 */
export function meaningful(node: SyntaxNode): SyntaxNode[] {
  return children(node).filter((c) => !PUNCT.has(c.name));
}

export interface CallArgs {
  positional: SyntaxNode[];
  keywords: Map<string, SyntaxNode>;
  /** 含 *args / **kwargs，参数无法静态确定 */
  starred: boolean;
}

export function callArgs(argList: SyntaxNode | null, src: string): CallArgs {
  const result: CallArgs = { positional: [], keywords: new Map(), starred: false };
  if (!argList) return result;
  const cs = children(argList).filter((c) => !PUNCT.has(c.name));
  for (let i = 0; i < cs.length; i++) {
    const c = cs[i];
    if (c.name === 'VariableName' && cs[i + 1]?.name === 'AssignOp') {
      const value = cs[i + 2];
      if (value) result.keywords.set(src.slice(c.from, c.to), value);
      i += 2;
    } else if (c.name === '*' || c.name === '**' || src.slice(c.from, c.to).startsWith('*')) {
      result.starred = true;
      i += 1;
    } else {
      result.positional.push(c);
    }
  }
  return result;
}

/* ---------------- 字符串字面量 ---------------- */

const STRING_PREFIX = /^[rRbBuUfF]{0,2}/;

function stringBody(raw: string): { body: string; raw: boolean; start: number; end: number } {
  const prefix = STRING_PREFIX.exec(raw)?.[0] ?? '';
  const rest = raw.slice(prefix.length);
  const quote = rest.startsWith('"""') || rest.startsWith("'''") ? rest.slice(0, 3) : rest.charAt(0);
  const start = prefix.length + quote.length;
  const end = raw.endsWith(quote) && raw.length - quote.length >= start ? raw.length - quote.length : raw.length;
  return { body: raw.slice(start, end), raw: /r/i.test(prefix), start, end };
}

function unescape(s: string, raw: boolean): string {
  if (raw) return s;
  return s.replace(/\\(\r?\n|\\|'|"|n|t|r|0|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4})/g, (_m, e: string) => {
    if (e.startsWith('\n') || e.startsWith('\r')) return '';
    switch (e[0]) {
      case 'n':
        return '\n';
      case 't':
        return '\t';
      case 'r':
        return '\r';
      case '0':
        return '\0';
      case 'x':
      case 'u':
        return String.fromCharCode(parseInt(e.slice(1), 16));
      default:
        return e;
    }
  });
}

/* ---------------- 求值 ---------------- */

export class Scope {
  private vars = new Map<string, PyVal>();

  constructor(readonly parent?: Scope) {}

  get(name: string): PyVal | undefined {
    return this.vars.get(name) ?? this.parent?.get(name);
  }

  set(name: string, v: PyVal): void {
    this.vars.set(name, v);
  }
}

export interface EvalHooks {
  /** 遇到函数调用时先交给钩子处理（qcl.Molecule、compile、argparse 等）；返回 undefined 表示交回默认处理 */
  call?(node: SyntaxNode, scope: Scope): PyVal | undefined;
}

const MATH_FN: Record<string, (...a: number[]) => number> = {
  sqrt: Math.sqrt,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  atan2: Math.atan2,
  exp: Math.exp,
  log: Math.log,
  radians: (d) => (d * Math.PI) / 180,
  degrees: (r) => (r * 180) / Math.PI,
  hypot: Math.hypot,
  floor: Math.floor,
  ceil: Math.ceil,
};

const MATH_CONST: Record<string, number> = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI };

function combine(a: NumExpr, b: NumExpr, op: (x: number, y: number) => number): NumExpr {
  return { params: [...new Set([...a.params, ...b.params])], fn: (v) => op(a.fn(v), b.fn(v)) };
}

const BIN_OPS: Record<string, (x: number, y: number) => number> = {
  '+': (x, y) => x + y,
  '-': (x, y) => x - y,
  '*': (x, y) => x * y,
  '/': (x, y) => x / y,
  '//': (x, y) => Math.floor(x / y),
  '%': (x, y) => x - y * Math.floor(x / y),
  '**': (x, y) => x ** y,
};

export class Evaluator {
  constructor(
    private readonly src: string,
    private readonly hooks: EvalHooks = {},
  ) {}

  text(node: SyntaxNode): string {
    return this.src.slice(node.from, node.to);
  }

  eval(node: SyntaxNode | null | undefined, scope: Scope): PyVal {
    if (!node) return UNKNOWN;
    switch (node.name) {
      case 'Number':
        return this.number(this.text(node));
      case 'String':
        return this.string(node);
      case 'FormatString':
        return this.formatString(node, scope);
      case 'ContinuedString':
        return this.concatStrings(meaningful(node).map((c) => this.eval(c, scope)));
      case 'Boolean':
        return { t: 'bool', v: this.text(node) === 'True' };
      case 'None':
        return { t: 'none' };
      case 'VariableName': {
        const name = this.text(node);
        return scope.get(name) ?? { t: 'unknown', why: `变量 ${name} 无法静态确定` };
      }
      case 'ParenthesizedExpression': {
        const inner = meaningful(node);
        return inner.length === 1 ? this.eval(inner[0], scope) : UNKNOWN;
      }
      case 'TupleExpression':
      case 'ArrayExpression':
        return { t: 'seq', items: meaningful(node).map((c) => this.eval(c, scope)) };
      case 'UnaryExpression':
        return this.unary(node, scope);
      case 'BinaryExpression':
        return this.binary(node, scope);
      case 'MemberExpression':
        return this.member(node, scope);
      case 'CallExpression':
        return this.call(node, scope);
      default:
        // 其他表达式（推导式、lambda、条件表达式等）：仍遍历子节点，以便登记其中的 qcl.Molecule 调用
        for (const c of children(node)) if (c.name === 'CallExpression') this.eval(c, scope);
        return UNKNOWN;
    }
  }

  private number(raw: string): PyVal {
    const s = raw.replace(/_/g, '');
    if (/[jJ]$/.test(s)) return { t: 'unknown', why: '不支持复数' };
    let v: number;
    if (/^0[xX]/.test(s)) v = parseInt(s.slice(2), 16);
    else if (/^0[oO]/.test(s)) v = parseInt(s.slice(2), 8);
    else if (/^0[bB]/.test(s)) v = parseInt(s.slice(2), 2);
    else v = Number(s);
    return Number.isFinite(v) ? constNum(v) : UNKNOWN;
  }

  private string(node: SyntaxNode): PyVal {
    const raw = this.text(node);
    const { body, raw: isRaw } = stringBody(raw);
    if (/^[rRuU]?[bB]|^[bB]/.test(raw)) return { t: 'unknown', why: '字节串不是原子字符串' };
    return constStr(unescape(body, isRaw));
  }

  private formatString(node: SyntaxNode, scope: Scope): PyVal {
    const raw = this.text(node);
    const { raw: isRaw, start, end } = stringBody(raw);
    const bodyFrom = node.from + start;
    const bodyTo = node.from + end;
    const parts: StrPart[] = [];
    const literal = (from: number, to: number) => {
      if (to > from) parts.push(unescape(this.src.slice(from, to), isRaw).replace(/\{\{/g, '{').replace(/\}\}/g, '}'));
    };
    let pos = bodyFrom;
    for (const rep of children(node).filter((c) => c.name === 'FormatReplacement')) {
      literal(pos, rep.from);
      const inner = children(rep).filter((c) => !['{', '}', 'FormatSpec', 'FormatConversion', '='].includes(c.name));
      const specNode = children(rep).find((c) => c.name === 'FormatSpec');
      const spec = specNode ? this.src.slice(specNode.from + 1, specNode.to) : '';
      const value = inner.length === 1 ? this.eval(inner[0], scope) : UNKNOWN;
      if (value.t === 'num') parts.push({ num: value.e, spec });
      else if (value.t === 'str') parts.push(...value.parts);
      else return { t: 'unknown', why: value.t === 'unknown' ? value.why : 'f-string 中有无法静态确定的值' };
      pos = rep.to;
    }
    literal(pos, bodyTo);
    return { t: 'str', parts };
  }

  private concatStrings(values: PyVal[]): PyVal {
    const parts: StrPart[] = [];
    for (const v of values) {
      if (v.t !== 'str') return UNKNOWN;
      parts.push(...v.parts);
    }
    return { t: 'str', parts };
  }

  private unary(node: SyntaxNode, scope: Scope): PyVal {
    const cs = children(node);
    const op = cs[0] ? this.text(cs[0]) : '';
    const operand = this.eval(cs[cs.length - 1], scope);
    if (operand.t !== 'num') return UNKNOWN;
    const e = operand.e;
    if (op === '-') return { t: 'num', e: { params: e.params, fn: (v) => -e.fn(v) } };
    if (op === '+') return operand;
    return UNKNOWN;
  }

  private binary(node: SyntaxNode, scope: Scope): PyVal {
    const cs = children(node);
    if (cs.length < 3) return UNKNOWN;
    const op = this.text(cs[1]).trim();
    const left = this.eval(cs[0], scope);
    const right = this.eval(cs[cs.length - 1], scope);
    if (left.t === 'num' && right.t === 'num' && BIN_OPS[op]) {
      return { t: 'num', e: combine(left.e, right.e, BIN_OPS[op]) };
    }
    if (op === '+' && left.t === 'str' && right.t === 'str') return { t: 'str', parts: [...left.parts, ...right.parts] };
    if (op === '+' && left.t === 'seq' && right.t === 'seq') return { t: 'seq', items: [...left.items, ...right.items] };
    return UNKNOWN;
  }

  private member(node: SyntaxNode, scope: Scope): PyVal {
    const cs = children(node);
    // 下标：seq[index]
    if (cs.some((c) => c.name === '[')) {
      const obj = this.eval(cs[0], scope);
      const idxNode = cs.find((c, i) => i > 0 && !PUNCT.has(c.name));
      const idx = idxNode ? asConstNumber(this.eval(idxNode, scope)) : null;
      if (obj.t === 'seq' && idx !== null && Number.isInteger(idx)) {
        const item = obj.items[idx < 0 ? obj.items.length + idx : idx];
        return item ?? UNKNOWN;
      }
      return UNKNOWN;
    }
    const prop = cs[cs.length - 1];
    const objNode = cs[0];
    const propName = this.text(prop);
    if (objNode.name === 'VariableName' && this.text(objNode) === 'math' && propName in MATH_CONST) {
      return constNum(MATH_CONST[propName]);
    }
    const obj = this.eval(objNode, scope);
    if (obj.t === 'ns') return obj.fields.get(propName) ?? { t: 'unknown', why: `${obj.name}.${propName} 无法静态确定` };
    return UNKNOWN;
  }

  private call(node: SyntaxNode, scope: Scope): PyVal {
    const hooked = this.hooks.call?.(node, scope);
    if (hooked) return hooked;
    const cs = children(node);
    const callee = cs[0];
    const args = callArgs(cs.find((c) => c.name === 'ArgList') ?? null, this.src);
    const values = args.positional.map((a) => this.eval(a, scope));
    // 关键字参数也要求值：其中可能包含 qcl.Molecule
    args.keywords.forEach((v) => this.eval(v, scope));
    if (args.starred) return UNKNOWN;

    let fnName = '';
    if (callee.name === 'VariableName') fnName = this.text(callee);
    else if (callee.name === 'MemberExpression') {
      const mc = children(callee);
      if (mc[0]?.name === 'VariableName' && this.text(mc[0]) === 'math') fnName = `math.${this.text(mc[mc.length - 1])}`;
    }
    const nums = values.map(asConstNumber);
    const numArgs = (): NumExpr[] | null =>
      values.every((v) => v.t === 'num') ? values.map((v) => (v as { e: NumExpr }).e) : null;

    if (fnName.startsWith('math.')) {
      const f = MATH_FN[fnName.slice(5)];
      const ne = numArgs();
      if (!f || !ne) return UNKNOWN;
      return {
        t: 'num',
        e: { params: [...new Set(ne.flatMap((x) => x.params))], fn: (v) => f(...ne.map((x) => x.fn(v))) },
      };
    }
    switch (fnName) {
      case 'tuple':
      case 'list':
        if (values.length === 0) return { t: 'seq', items: [] };
        return values[0].t === 'seq' ? values[0] : UNKNOWN;
      case 'range': {
        if (!nums.every((n) => n !== null && Number.isInteger(n)) || nums.length === 0 || nums.length > 3) return UNKNOWN;
        const [a, b, step] =
          nums.length === 1 ? [0, nums[0]!, 1] : [nums[0]!, nums[1]!, nums.length === 3 ? nums[2]! : 1];
        if (step === 0) return UNKNOWN;
        const items: PyVal[] = [];
        for (let x = a; step > 0 ? x < b : x > b; x += step) {
          items.push(constNum(x));
          if (items.length > 1000) return UNKNOWN;
        }
        return { t: 'seq', items };
      }
      case 'float':
      case 'abs':
      case 'round':
      case 'int': {
        const ne = numArgs();
        if (!ne || ne.length === 0) return UNKNOWN;
        const [x, digits] = ne;
        const f =
          fnName === 'float'
            ? (v: Readonly<Record<string, number>>) => x.fn(v)
            : fnName === 'abs'
              ? (v: Readonly<Record<string, number>>) => Math.abs(x.fn(v))
              : fnName === 'int'
                ? (v: Readonly<Record<string, number>>) => Math.trunc(x.fn(v))
                : (v: Readonly<Record<string, number>>) => {
                    const k = digits ? 10 ** digits.fn(v) : 1;
                    return Math.round(x.fn(v) * k) / k;
                  };
        return { t: 'num', e: { params: [...new Set(ne.flatMap((p) => p.params))], fn: f } };
      }
      case 'len':
        return values[0]?.t === 'seq' ? constNum(values[0].items.length) : UNKNOWN;
      case 'min':
      case 'max': {
        const items = values.length === 1 && values[0].t === 'seq' ? values[0].items : values;
        const ns = items.map(asConstNumber);
        if (ns.length === 0 || ns.some((n) => n === null)) return UNKNOWN;
        return constNum(fnName === 'min' ? Math.min(...(ns as number[])) : Math.max(...(ns as number[])));
      }
      default:
        return UNKNOWN;
    }
  }
}
