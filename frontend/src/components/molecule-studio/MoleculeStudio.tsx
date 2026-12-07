import { lazy, Suspense, useEffect, useState } from 'react';
import { buildMolecule } from './chem/build';
import { disposeChemService, getChemService } from './chem/chemService';
import { writeMolfile, parseStructureFile, FileParseError } from './chem/parsers';
import { errorMessage, sentence } from './utils/format';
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
  const sendToBoard = useAppStore((s) => s.sendToBoard);
  const [injectError, setInjectError] = useState<string | null>(null);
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
      useAppStore.setState({ activeTab: 'board', handoff: null });
    };
  }, []);

  // Agent（open_molecule_board 工具）推送：QCL 直接进入代码标签；
  // 结构文件在浏览器解析 + 生成 3D 后送入画板。
  useEffect(() => {
    if (!injection) return;
    const { format, content, label } = injection;
    if (format === 'qcl') {
      setActiveTab('qcl');
      clearInjection();
      return;
    }
    let cancelled = false;
    setInjectError(null);
    (async () => {
      try {
        const file = format === 'molfile' ? 'agent.mol' : `agent.${format}`;
        const parsed = parseStructureFile(file, content);
        const struct = parsed.structures[0];
        if (!struct) throw new FileParseError('文件中没有可用的分子结构。');
        let molecule = buildMolecule(struct, { sourceLabel: label || file });
        const service = getChemService();
        if (struct.is2D) {
          const generated = await service.generate3D(writeMolfile(molecule, '2D'));
          if (generated) {
            molecule = {
              ...molecule,
              atoms: generated.molecule.atoms,
              bonds: generated.molecule.bonds,
              coords: generated.molecule.coords,
              bondsPerceived: false,
              geometryGenerated: true,
            };
          }
        }
        const two = await service.to2D(writeMolfile(molecule));
        if (cancelled) return;
        sendToBoard({
          molfile2d: two.molfile,
          idcode: two.idcode,
          molecule,
          label: label || file,
        });
        setActiveTab('board');
      } catch (e) {
        if (!cancelled) setInjectError(sentence(errorMessage(e)));
      } finally {
        if (!cancelled) clearInjection();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [injection, clearInjection, sendToBoard, setActiveTab]);

  return (
    <div className="molecule-studio">
      <TopBar />
      {injectError ? (
        <div className="studio-banner" role="alert">{injectError}</div>
      ) : null}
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
