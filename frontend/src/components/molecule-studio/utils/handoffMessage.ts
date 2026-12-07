import { moleculeFormula } from '../chem/model';
import type { BoardSnapshot } from '../store/appStore';

/** 把画板当前结构整理成一条可发给 Agent 的消息（含 2D Molfile）。 */
export function buildStudioMessage(snapshot: BoardSnapshot): string | null {
  const { molecule, molfile2d, label } = snapshot;
  if (!molecule || molecule.atoms.length === 0) return null;
  const formula = moleculeFormula(molecule) || '未知';
  const head =
    `【分子画板】当前画布结构：${label || formula}，${molecule.atoms.length} 个原子，` +
    `电荷 ${molecule.totalCharge}，多重度 ${molecule.multiplicity}。` +
    '请基于该结构继续分析或计算。';
  if (!molfile2d) return head;
  return `${head}\n\n\`\`\`molfile\n${molfile2d.trim()}\n\`\`\``;
}
