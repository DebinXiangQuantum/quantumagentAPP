/**
 * InspectorPage.tsx —— 主区「硬件拓扑 / 任务 DAG」页面（v1.24）。
 *
 * 职责：左侧导航的「硬件拓扑」「任务 DAG」进入后，在对话区位置渲染对应
 * 内容（复用 InspectorBody）；切换只走左侧导航，页内不再重复 tablist。
 * Props 契约：无 props；当前 tab 来自 uiStore.inspectorTab。
 */
import { useUiStore } from '../../store/uiStore';
import { useTranslate } from '../../i18n';
import { InspectorBody } from './InspectorPanel';

export function InspectorPage(): JSX.Element {
  const t = useTranslate();
  const tab = useUiStore((s) => s.inspectorTab);

  return (
    <section className="inspector-page" data-testid="inspector-page" aria-label={t('inspector.aria')}>
      <div className="inspector-page__inner">
        <div className="inspector-page__body" data-testid="inspector-page-body">
          <InspectorBody tab={tab} />
        </div>
      </div>
    </section>
  );
}
