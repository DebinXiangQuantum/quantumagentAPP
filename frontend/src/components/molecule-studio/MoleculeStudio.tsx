import { lazy, Suspense, useEffect, useState } from 'react';
import { disposeChemService, getChemService } from './chem/chemService';
import { StateBox } from './components/common/StateBox';
import { TabBar } from './components/layout/TabBar';
import { TopBar } from './components/layout/TopBar';
import { t } from './i18n';
import { useAppStore, type TabId } from './store/appStore';
import { BoardTab } from './tabs/BoardTab';
import { UploadTab } from './tabs/UploadTab';

import './styles/layout.css';
import './styles/controls.css';
import './styles/editors.css';

const QclTab = lazy(() => import('./tabs/QclTab'));

/** 页面加载后稍等片刻再预热化学运算模块，缩短第一次生成 3D 的等待。 */
const WARMUP_DELAY_MS = 1200;

/** 登录后由工作台按需加载。三个标签共享本页的分子编辑和预览状态。 */
export default function MoleculeStudio(): JSX.Element {
  const active = useAppStore((s) => s.activeTab);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const injection = useAppStore((s) => s.injection);
  const clearInjection = useAppStore((s) => s.clearInjection);
  // 标签切走后保留内容（不卸载）；QCL 标签首次打开时才加载编辑器代码
  const [visited, setVisited] = useState<ReadonlySet<TabId>>(() => new Set([active]));

  useEffect(() => {
    setVisited((prev) => (prev.has(active) ? prev : new Set([...prev, active])));
  }, [active]);

  useEffect(() => {
    const id = window.setTimeout(() => {
      getChemService()
        .warmup()
        .catch(() => undefined);
    }, WARMUP_DELAY_MS);
    return () => {
      window.clearTimeout(id);
      disposeChemService();
      useAppStore.setState({ activeTab: 'board', handoff: null, uploadDraft: null });
    };
  }, []);

  // Agent（open_molecule_board 工具）推送：QCL 进入代码标签；
  // 结构文件进入「上传文件」标签，按真实文件载入并展示文件信息与预览。
  useEffect(() => {
    if (!injection) return;
    setActiveTab(injection.format === 'qcl' ? 'qcl' : 'upload');
    clearInjection();
  }, [injection, clearInjection, setActiveTab]);

  return (
    <div className="molecule-studio">
      <TopBar />
      <TabBar />
      <main className="main">
        <section
          id="panel-board"
          role="tabpanel"
          aria-labelledby="tab-board"
          className="tab-panel layout-board"
          hidden={active !== 'board'}
        >
          <BoardTab />
        </section>
        <section
          id="panel-qcl"
          role="tabpanel"
          aria-labelledby="tab-qcl"
          className="tab-panel layout-qcl"
          hidden={active !== 'qcl'}
        >
          {visited.has('qcl') && (
            <Suspense fallback={<StateBox kind="loading" message={t('common.loading')} />}>
              <QclTab />
            </Suspense>
          )}
        </section>
        <section
          id="panel-upload"
          role="tabpanel"
          aria-labelledby="tab-upload"
          className="tab-panel layout-upload"
          hidden={active !== 'upload'}
        >
          <UploadTab />
        </section>
      </main>
    </div>
  );
}
