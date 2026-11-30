/**
 * molecule.ts —— 把坐标串压成可读化学式（如 "H₂O"）。
 *
 * 优先使用后端 summary.formula；此函数作为前端兜底（如测试/旧数据）。
 * 与后端 qap.agents.chemflow_skills.molecule_formula 保持一致的命名规则。
 */

const H_FIRST_GROUPS = new Set(['O', 'S', 'Se', 'Te', 'F', 'Cl', 'Br', 'I']);

const SUBDIGITS = ['₀', '₁', '₂', '₃', '₄', '₅', '₆', '₇', '₈', '₉'];
function sub(n: number): string {
  return String(n)
    .split('')
    .map((d) => SUBDIGITS[Number(d)] ?? d)
    .join('');
}

export function moleculeFormula(molecule: string, charge = 0): string {
  const symbols: string[] = [];
  for (const chunk of molecule.replace(/\n/g, ';').split(';')) {
    const parts = chunk.trim().split(/\s+/);
    if (parts.length > 0 && parts[0]) symbols.push(parts[0]);
  }
  if (symbols.length === 0) return molecule.trim();

  const order: string[] = [];
  const counts: Record<string, number> = {};
  for (const sym of symbols) {
    if (!(sym in counts)) {
      order.push(sym);
      counts[sym] = 0;
    }
    counts[sym] += 1;
  }
  if (order.length === 2 && order.includes('H')) {
    const other = order[0] === 'H' ? order[1] : order[0];
    const next = H_FIRST_GROUPS.has(other) ? ['H', other] : [other, 'H'];
    order.length = 0;
    order.push(...next);
  }
  let body = order
    .map((sym) => (counts[sym] > 1 ? `${sym}${sub(counts[sym])}` : sym))
    .join('');
  if (charge > 0) body += charge === 1 ? '⁺' : `${sub(charge)}⁺`;
  else if (charge < 0) body += charge === -1 ? '⁻' : `${sub(-charge)}⁻`;
  return body;
}
