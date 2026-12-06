import { useState, type ReactNode } from 'react';
import { moleculeFormula, type MoleculeData } from '../../chem/model';
import { t } from '../../i18n';
import { ResetIcon } from '../common/icons';
import { Segmented } from '../common/Segmented';
import { StateBox } from '../common/StateBox';
import { Molecule3DViewer, type ViewStyle } from './Molecule3DViewer';

interface Props {
  molecule: MoleculeData | null;
  /** 没有分子时的引导文字 */
  emptyText: string;
  /** 正在生成 / 解析 */
  busy?: boolean;
  busyText?: string;
  /** 出错信息（保留上一次结果时叠加显示） */
  error?: string | null;
}

/** 3D 预览面板：工具栏（样式、元素标签、重置视角）+ 画布 + 分子式等信息。 */
export function ViewerPanel({ molecule, emptyText, busy, busyText, error }: Props) {
  const [style, setStyle] = useState<ViewStyle>('ballstick');
  const [labels, setLabels] = useState(false);
  const [reset, setReset] = useState(0);
  const hasMolecule = !!molecule && molecule.atoms.length > 0;

  let overlay: ReactNode = null;
  if (busy) overlay = <StateBox kind="loading" overlay message={busyText ?? t('viewer.generating')} />;
  else if (!hasMolecule && error) overlay = <StateBox kind="error" message={error} />;
  else if (!hasMolecule) overlay = <StateBox kind="empty" message={emptyText} />;

  return (
    <section className="panel" aria-label={t('viewer.title3d')}>
      <header className="panel-header">
        <span className="panel-title">{t('viewer.title3d')}</span>
        <div className="panel-tools">
          <Segmented<ViewStyle>
            label={t('viewer.style')}
            value={style}
            onChange={setStyle}
            disabled={!hasMolecule}
            options={[
              { value: 'ballstick', label: t('viewer.ballstick') },
              { value: 'stick', label: t('viewer.stick') },
              { value: 'spacefill', label: t('viewer.spacefill') },
            ]}
          />
          <label className="toggle">
            <input
              type="checkbox"
              checked={labels}
              disabled={!hasMolecule}
              onChange={(e) => setLabels(e.target.checked)}
            />
            {t('viewer.labels')}
          </label>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={!hasMolecule}
            onClick={() => setReset((n) => n + 1)}
            title={t('viewer.reset')}
          >
            <ResetIcon />
            {t('viewer.reset')}
          </button>
        </div>
      </header>
      <div className="panel-body">
        <Molecule3DViewer
          molecule={hasMolecule ? molecule : null}
          style={style}
          showLabels={labels}
          resetSignal={reset}
          label={hasMolecule ? `${t('viewer.title3d')}：${moleculeFormula(molecule!)}` : t('viewer.title3d')}
        />
        {hasMolecule && molecule!.geometryGenerated && (
          <span className="viewer-note">{t('viewer.generatedNote')}</span>
        )}
        {overlay}
      </div>
      {error && hasMolecule && (
        <div className="panel-footer">
          <span className="hint danger" role="alert">
            {error}
          </span>
        </div>
      )}
      <footer className="panel-footer">
        <div className="stats">
          <span>
            {t('common.formula')} <span className="mono">{hasMolecule ? moleculeFormula(molecule!) : '—'}</span>
          </span>
          <span>
            {t('common.atoms')} <span className="mono">{hasMolecule ? molecule!.atoms.length : '—'}</span>
          </span>
        </div>
      </footer>
    </section>
  );
}
