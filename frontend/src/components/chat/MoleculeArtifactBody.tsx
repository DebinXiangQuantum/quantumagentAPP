/**
 * MoleculeArtifactBody.tsx —— 对话内嵌「分子结果卡片」正文（artifact.type='molecule'）。
 *
 * 职责：把 Agent 推送到画板的结构落成一张卡片——3D 渲染 + 分子式/能量 + 一键进入
 * 计算报告页。替代「推送即自动跳转画板」的旧交互。
 * 契约：payload = { format, content, label?, energy_hartree?, run_id? }；
 *   Agent 生成的 XYZ 常省略首行原子数，解析前自动补全；结构解析失败时显示简洁
 *   占位卡（绝不展示原始坐标文本）。
 */
import { useMemo } from 'react';
import { useTranslate } from '../../i18n';
import { useUiStore } from '../../store/uiStore';
import { useAppStore as useStudioStore, type StudioInjection } from '../molecule-studio/store/appStore';
import { parseStructureFile } from '../molecule-studio/chem/parsers';
import { buildMolecule } from '../molecule-studio/chem/build';
import { moleculeFormula, type MoleculeData } from '../molecule-studio/chem/model';
import { Molecule3DViewer } from '../molecule-studio/components/viewer/Molecule3DViewer';
import { Protein3DViewer } from '../molecule-studio/components/viewer/Protein3DViewer';
import type { ArtifactContext } from './renderers';

interface MoleculePayload {
  format?: unknown;
  content?: unknown;
  label?: unknown;
  energy_hartree?: unknown;
  run_id?: unknown;
  protein?: unknown;
}

interface ProteinMeta {
  pdb_id: string;
  name: string;
  atoms: number;
  residues: number;
  chains: string[];
  truncated?: boolean;
}

/** 读取蛋白质卡片元数据（payload.protein）；不是蛋白返回 null。 */
function readProtein(raw: unknown): ProteinMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const pdbId = typeof p.pdb_id === 'string' ? p.pdb_id : '';
  if (!pdbId) return null;
  return {
    pdb_id: pdbId,
    name: typeof p.name === 'string' ? p.name : pdbId,
    atoms: typeof p.atoms === 'number' ? p.atoms : 0,
    residues: typeof p.residues === 'number' ? p.residues : 0,
    chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
    truncated: p.truncated === true,
  };
}

/** 结构格式 → 供 parseStructureFile 用的临时文件名（决定解析器）。 */
const FILE_BY_FORMAT: Record<string, string> = {
  xyz: 'structure.xyz',
  pdb: 'structure.pdb',
  mol2: 'structure.mol2',
  sdf: 'structure.sdf',
  molfile: 'structure.mol',
};

const ATOM_LINE = /^\s*([A-Z][a-z]?)\s+-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?/;

/** Agent 常输出「CO2\nC 0 0 0\nO ...」这种缺少原子数首行的 XYZ，解析前补全。 */
function normalizeStructure(format: string, content: string): { format: string; content: string } {
  const lines = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (format === 'xyz' || (format === '' && lines.length >= 2 && lines.slice(1).every((l) => ATOM_LINE.test(l)))) {
    const firstIsCount = /^\s*\d+\s*$/.test(lines[0] ?? '');
    const atomLines = firstIsCount ? lines.slice(2) : lines.slice(1);
    if (atomLines.length > 0 && atomLines.every((l) => ATOM_LINE.test(l))) {
      const label = firstIsCount ? (lines[1] ?? 'molecule') : (lines[0] ?? 'molecule');
      return {
        format: 'xyz',
        content: `${atomLines.length}\n${label}\n${atomLines.join('\n')}\n`,
      };
    }
  }
  return { format, content };
}

function parseMolecule(format: string, content: string): MoleculeData | null {
  const norm = normalizeStructure(format, content);
  const name = FILE_BY_FORMAT[norm.format];
  if (!name || !norm.content.trim()) return null;
  try {
    const out = parseStructureFile(name, norm.content);
    const s = out.structures[0];
    if (!s) return null;
    return buildMolecule(s, { sourceLabel: name });
  } catch {
    return null;
  }
}

export function MoleculeArtifactBody({
  payload,
  context,
  compact = false,
  hideReportButton = false,
}: {
  payload: unknown;
  context?: ArtifactContext;
  compact?: boolean;
  hideReportButton?: boolean;
}): JSX.Element {
  const t = useTranslate();
  const p = (payload && typeof payload === 'object' ? payload : {}) as MoleculePayload;
  const format = typeof p.format === 'string' ? p.format : '';
  const content = typeof p.content === 'string' ? p.content : '';
  const label = typeof p.label === 'string' ? p.label : '';
  const energy =
    typeof p.energy_hartree === 'number' && Number.isFinite(p.energy_hartree)
      ? p.energy_hartree
      : null;
  const protein = useMemo(() => readProtein(p.protein), [p.protein]);

  // 蛋白质走专门的 PDB 3D 渲染（大分子不走 999 原子上限的 Molfile 路径）
  const molecule = useMemo(
    () => (protein ? null : parseMolecule(format, content)),
    [protein, format, content],
  );
  const formula = molecule ? moleculeFormula(molecule) : '';

  const openReport = (): void => {
    const cid = context?.conversationId;
    if (cid && typeof window !== 'undefined') {
      useUiStore.getState().openConversationReport(cid, context?.artifactId, context?.messageId);
      return;
    }
    useStudioStore.getState().injectFromAgent({
      format: format as StudioInjection['format'],
      content,
      label,
    });
    if (typeof window !== 'undefined') window.location.hash = '#/molecule-studio';
  };

  return (
    <div
      className={`molecule-card${compact ? ' molecule-card--compact' : ''}`}
      data-testid="molecule-card"
      data-kind={protein ? 'protein' : 'molecule'}
    >
      {protein ? (
        <div className="molecule-card__viewer molecule-card__viewer--protein">
          <Protein3DViewer pdbText={content} label={label || protein.name || 'protein'} />
        </div>
      ) : molecule ? (
        <div className="molecule-card__viewer">
          <Molecule3DViewer
            molecule={molecule}
            style="ballstick"
            showLabels={false}
            resetSignal={0}
            label={label || formula || 'molecule'}
          />
        </div>
      ) : (
        <div className="molecule-card__placeholder" data-testid="molecule-card-placeholder">
          <span className="molecule-card__placeholder-icon" aria-hidden="true">⬡</span>
          <span className="molecule-card__placeholder-text">{label || formula || t('molecule.card.noStructure')}</span>
        </div>
      )}
      <div className="molecule-card__stats">
        {protein ? (
          <>
            <span>
              {t('molecule.card.residues', { count: protein.residues })}
            </span>
            {protein.chains.length > 0 ? (
              <span>{t('molecule.card.chains', { chains: protein.chains.join(', ') })}</span>
            ) : null}
            <span>{t('molecule.card.atoms', { count: protein.atoms })}</span>
            <span className="mono">{t('molecule.card.pdbId', { id: protein.pdb_id })}</span>
          </>
        ) : (
          <>
            {formula ? (
              <span>
                {t('molecule.card.formula')} <b>{formula}</b>
              </span>
            ) : null}
            {molecule ? (
              <span>{t('molecule.card.atoms', { count: molecule.atoms.length })}</span>
            ) : null}
            {molecule ? (
              <span>{t('molecule.card.charge', { charge: molecule.totalCharge })}</span>
            ) : null}
            <span className="molecule-card__energy" data-testid="molecule-card-energy">
              {energy !== null
                ? t('molecule.card.energy', { value: energy.toFixed(4) })
                : t('molecule.card.noEnergy')}
            </span>
          </>
        )}
      </div>
      {protein ? (
        <p className="molecule-card__source text-faint">
          {t('molecule.card.proteinSource', { id: protein.pdb_id })}
        </p>
      ) : null}
      {protein || compact || hideReportButton ? null : (
        <div className="molecule-card__actions">
          <button
            type="button"
            className="btn btn--sm btn--primary molecule-card__btn"
            data-testid="molecule-card-report"
            onClick={openReport}
          >
            {t('molecule.card.report')}
          </button>
        </div>
      )}
    </div>
  );
}
