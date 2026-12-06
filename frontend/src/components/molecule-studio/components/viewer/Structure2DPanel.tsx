import { useMemo } from 'react';
import { themeSvg } from '../../chem/svgTheme';
import { t } from '../../i18n';
import { useUiStore } from '../../../../store/uiStore';
import { StateBox } from '../common/StateBox';

interface Props {
  /** OpenChemLib 生成的 SVG；null 表示还没有结构 */
  svg: string | null;
  emptyText: string;
  busy?: boolean;
  error?: string | null;
  label?: string;
}

/** 只读 2D 结构图（标签 2、3 用）。 */
export function Structure2DPanel({ svg, emptyText, busy, error, label }: Props) {
  const theme = useUiStore((s) => s.theme);
  const html = useMemo(() => (svg ? themeSvg(svg, theme) : ''), [svg, theme]);
  return (
    <section className="panel" aria-label={t('viewer.title2d')}>
      <header className="panel-header">
        <span className="panel-title">{t('viewer.title2d')}</span>
      </header>
      <div className="panel-body">
        {svg && (
          <div
            className="structure2d"
            role="img"
            aria-label={label ?? t('viewer.title2d')}
            // SVG 由 OpenChemLib 根据原子与化学键生成，不含用户输入的文本
            dangerouslySetInnerHTML={{ __html: html }}
          />
        )}
        {busy && <StateBox kind="loading" overlay={!!svg} message={t('common.loading')} />}
        {!busy && !svg && (error ? <StateBox kind="error" message={error} /> : <StateBox kind="empty" message={emptyText} />)}
      </div>
    </section>
  );
}
