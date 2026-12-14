/**
 * MoleculeArtifactBody.tsx —— 对话内嵌「分子结果卡片」正文（artifact.type='molecule'）。
 *
 * 职责：把 Agent 推送到画板的结构落成一张卡片——3D 渲染 + 能量 + 一键进入
 * 分子画板查看详细报告。替代「推送即自动跳转画板」的旧交互。
 * 契约：payload = { format, content, label?, energy_hartree?, run_id? }；
 *   结构解析失败（如 qcl 源码）时降级为代码预览，仍可点按钮进入画板。
 */
import { useMemo } from 'react';
import { useTranslate } from '../../i18n';
import { useUiStore } from '../../store/uiStore';
import { useAppStore as useStudioStore, type StudioInjection } from '../molecule-studio/store/appStore';
import { parseStructureFile } from '../molecule-studio/chem/parsers';
import { buildMolecule } from '../molecule-studio/chem/build';
import { moleculeFormula, type MoleculeData } from '../molecule-studio/chem/model';
import { Molecule3DViewer } from '../molecule-studio/components/viewer/Molecule3DViewer';

interface MoleculePayload {
  format?: unknown;
  content?: unknown;
  label?: unknown;
  energy_hartree?: unknown;
  run_id?: unknown;
}

/** 结构格式 → 供 parseStructureFile 用的临时文件名（决定解析器）。 */
const FILE_BY_FORMAT: Record<string, string> = {
  xyz: 'structure.xyz',
  pdb: 'structure.pdb',
  mol2: 'structure.mol2',
  sdf: 'structure.sdf',
  molfile: 'structure.mol',
};

function parseMolecule(format: string, content: string): MoleculeData | null {
  const name = FILE_BY_FORMAT[format];
  if (!name || !content.trim()) return null;
  try {
    const out = parseStructureFile(name, content);
    const s = out.structures[0];
    if (!s) return null;
    return buildMolecule(s, { sourceLabel: name });
  } catch {
    return null;
  }
}

export function MoleculeArtifactBody({ payload }: { payload: unknown }): JSX.Element {
  const t = useTranslate();
  const p = (payload && typeof payload === 'object' ? payload : {}) as MoleculePayload;
  const format = typeof p.format === 'string' ? p.format : '';
  const content = typeof p.content === 'string' ? p.content : '';
  const label = typeof p.label === 'string' ? p.label : '';
  const energy =
    typeof p.energy_hartree === 'number' && Number.isFinite(p.energy_hartree)
      ? p.energy_hartree
      : null;
  const runId = typeof p.run_id === 'string' && p.run_id.trim() ? p.run_id.trim() : '';

  const molecule = useMemo(() => parseMolecule(format, content), [format, content]);
  const formula = molecule ? moleculeFormula(molecule) : '';

  const openReport = (): void => {
    useStudioStore.getState().injectFromAgent({
      format: format as StudioInjection['format'],
      content,
      label,
    });
    if (typeof window !== 'undefined') window.location.hash = '#/molecule-studio';
  };

  const openTrajectory = (): void => {
    if (runId) useUiStore.getState().openTrajectories(runId);
  };

  return (
    <div className="molecule-card" data-testid="molecule-card">
      {molecule ? (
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
        <pre className="molecule-card__raw mono">{content.slice(0, 600)}</pre>
      )}
      <div className="molecule-card__stats">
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
      </div>
      <div className="molecule-card__actions">
        <button
          type="button"
          className="btn btn--sm btn--primary molecule-card__btn"
          data-testid="molecule-card-report"
          onClick={openReport}
        >
          {t('molecule.card.report')}
        </button>
        {runId ? (
          <button
            type="button"
            className="btn btn--sm molecule-card__btn"
            data-testid="molecule-card-trajectory"
            onClick={openTrajectory}
          >
            {t('molecule.card.trajectory')}
          </button>
        ) : null}
      </div>
    </div>
  );
}
