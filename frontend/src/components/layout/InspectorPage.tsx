/**
 * InspectorPage.tsx —— 主区「硬件拓扑 / 任务 DAG」页面（v1.24）。
 *
 * 职责：左侧导航的「硬件拓扑」「任务 DAG」进入后，在对话区位置渲染对应
 * 内容（复用 InspectorBody）；页内保留 tablist 可在两者间切换。
 * Props 契约：无 props；当前 tab 来自 uiStore.inspectorTab。
 */
import { useUiStore } from '../../store/uiStore';
import { useTranslate } from '../../i18n';
import { InspectorBody, INSPECTOR_TABS } from './InspectorPanel';

export function InspectorPage(): JSX.Element {
  const t = useTranslate();
  const tab = useUiStore((s) => s.inspectorTab);
  const selectTab = useUiStore((s) => s.selectInspectorTab);

  return (
    <section className="inspector-page" data-testid="inspector-page" aria-label={t('inspector.aria')}>
      <div className="inspector-page__inner">
        <header className="inspector-page__header">
          <h2 className="inspector-page__title">
            {t(tab === 'hardware' ? 'inspector.tab.hardware' : 'inspector.tab.dag')}
          </h2>
          <div className="inspector-page__tabs" role="tablist" aria-label={t('inspector.tabs')}>
            {INSPECTOR_TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                className="tab"
                aria-selected={tab === item.id}
                onClick={() => selectTab(item.id)}
              >
                {t(item.key)}
              </button>
            ))}
          </div>
        </header>
        <div className="inspector-page__body" data-testid="inspector-page-body">
          <InspectorBody tab={tab} />
        </div>
      </div>
    </section>
  );
}
