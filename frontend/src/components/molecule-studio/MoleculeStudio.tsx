/**
 * 登录后的独立分子工作台。QCL、文件、图表和手绘共用一套右侧编辑器与导出快照。
 * 除非用户确认，来源切换不能覆盖手绘内容，右侧操作也不会擅自重写程序。
 */
import { useUiStore } from '../../store/uiStore';
import { useAppStore as useChatStore } from '../../store/appStore';
import { useCallback, useEffect, useRef, useState } from 'react';
import { disposeChemService, getChemService } from './chem/chemService';
import { ConfirmDialog } from './components/common/ConfirmDialog';
import { ExportMenu } from './components/files/ExportMenu';
import { ImportDialog, parseStudioFile, prepareStructure, type StructureFile } from './components/files/ImportDialog';
import { Splitter } from './components/layout/Splitter';
import { TopBar } from './components/layout/TopBar';
import { QuickStart } from './components/qcl/QuickStart';
import { AgentDialog } from './components/qcl/AgentDialog';
import { ResultsPanel, type Point } from './components/results/ResultsPanel';
import { t } from './i18n';
import { singlePointProgram } from './qcl/fromBoard';
import { usePreview } from './qcl/usePreview';
import { parseQcl } from './qcl/parser';
import { buildMolecule } from './chem/build';
import type { MoleculeData } from './chem/model';
import { useStudioRun } from './store/useStudioRun';
import { useAppStore, draftFileName, type RunSnapshot, type Loaded, type StudioSource } from './store/appStore';
import { BoardTab } from './tabs/BoardTab';
import QclTab from './tabs/QclTab';
import { buildStudioMessage } from './utils/handoffMessage';
import { errorMessage } from './utils/format';
import './styles/layout.css';
import './styles/controls.css';
import './styles/editors.css';
import './styles/workspace.css';

interface Prompt {
  title: string;
  body: string;
  apply: () => void;
  label?: string;
}

/** 工作台组件。解析及运行各自带有失效保护，只有当前结果可更新画布。 */
export default function MoleculeStudio({ embedded = false }: { embedded?: boolean } = {}) {
  // 与新版外壳的侧栏抽屉断点保持一致。离开小屏时恢复用户原先的桌面折叠偏好。
  useEffect(() => {
    if (!embedded || !window.matchMedia) return;
    const drawer = window.matchMedia('(max-width: 959px)');
    let desktop = useUiStore.getState().sidebarCollapsed;
    const sync = () => {
      const shell = useUiStore.getState();
      if (drawer.matches) desktop = shell.sidebarCollapsed;
      shell.setSidebarCollapsed(drawer.matches || desktop);
    };
    if (drawer.matches) sync();
    drawer.addEventListener?.('change', sync);
    return () => drawer.removeEventListener?.('change', sync);
  }, [embedded]);

  const program = useAppStore((s) => s.program);
  const injection = useAppStore((s) => s.injection);
  const current = useAppStore((s) => s.current);
  const [source, setSource] = useState<StudioSource>(() => useAppStore.getState().draft);
  const [importing, setImporting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [notice, setNotice] = useState('');
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [enlarged, setEnlarged] = useState(false);
  const [left, setLeft] = useState(50);
  const defaultEditor = embedded ? 51 : 55;
  const [editor, setEditor] = useState(defaultEditor);
  const [board, setBoard] = useState(56);
  const [collapsed, setCollapsed] = useState(false);
  const ticket = useRef(0);
  const preview = usePreview(program);
  const execution = useStudioRun();
  const { run, running } = execution;
  const detached = source !== null;
  const stale = !detached && (preview.stale || preview.busy || Boolean(preview.error));
  const active = source ? source.structure : preview.structure;
  const blocked = loading || stale;
  const manual = source?.kind === 'board';

  /** 嵌入平台时，把文件与 Agent 动作注册给平台顶栏图标组。 */
  const setStudioOps = useUiStore((s) => s.setStudioOps);
  const sendToChat = useCallback(async () => {
    const message = current ? buildStudioMessage(current) : null;
    if (!message || blocked || sending) return;
    setNotice('');
    setSending(true);
    try {
      await useChatStore.getState().sendMessage(message);
      if (useChatStore.getState().sendError) {
        throw new Error(useChatStore.getState().sendError!);
      }
      window.location.hash = '';
    } catch (e) {
      setNotice(errorMessage(e));
    } finally {
      setSending(false);
    }
  }, [blocked, current, sending]);

  useEffect(() => {
    if (!embedded) return;
    setStudioOps({
      canUpload: true,
      canDownload: !!current && !blocked,
      canSend: !!current && !blocked,
      busy: sending,
      openUpload: () => setImporting(true),
      send: () => { void sendToChat(); },
    });
    return () => setStudioOps(null);
  }, [blocked, current, embedded, sending, sendToChat, setStudioOps]);

  useEffect(() => {
    const warm = window.setTimeout(
      () =>
        void getChemService()
          .warmup()
          .catch(() => undefined),
      1200,
    );
    return () => {
      window.clearTimeout(warm);
      ticket.current++;
      disposeChemService();
      useAppStore.setState({ current: null });
    };
  }, []);

  useEffect(() => {
    if (source?.kind !== 'board') {
      useAppStore.setState({ draft: source });
    } else if (current?.idcode && current.molfile2d) {
      const { molecule, label, molfile2d, idcode } = current;
      useAppStore.setState({ draft: { kind: 'board', structure: { molecule, label, molfile2d, idcode } } });
    } else if (!source.structure) {
      useAppStore.setState({ draft: null });
    }
  }, [source, current]);

  const resetLoad = useCallback(() => {
    ticket.current++;
    setLoading(false);
    setNotice('');
  }, []);
  const onEdit = useCallback(() => {
    resetLoad();
    setSource({ kind: 'board' });
  }, [resetLoad]);
  const follow = () => {
    resetLoad();
    setSource(null);
  };
  const change = (next: string) => useAppStore.setState({ program: next });

  /** 模板和 Agent 草稿都先保留用户正在编辑的代码，历史结果绝不触发自动重跑。 */
  function replaceCode(next: string, history?: RunSnapshot) {
    const apply = () => {
      follow();
      preview.reset();
      const previous = useAppStore.getState().run;
      useAppStore.setState({
        program: next,
        run: previous?.result.status === 'running' ? previous : (history ?? null),
      });
      setHidden(false);
      setCollapsed(false);
    };
    if ((program.trim() && program !== next) || manual) {
      setPrompt({
        title: '替换当前内容？',
        body: '将载入新程序，并用其中的分子更新画板。未保存的内容会被替换。',
        apply,
      });
    } else apply();
  }

  /** 文件导入和图表点选择同一条路径，解析完成前保留旧结构。 */
  const loadFile = async (file: StructureFile, index: number, kind: Loaded['kind'], reference?: MoleculeData) => {
    const id = ++ticket.current;
    setNotice('');
    setLoading(true);
    try {
      const structure = await prepareStructure(file, index, reference);
      if (id === ticket.current) setSource({ kind, file, index, structure });
    } catch (err) {
      if (id === ticket.current) setNotice(errorMessage(err));
    } finally {
      if (id === ticket.current) setLoading(false);
    }
  };
  function importStructure(
    file: StructureFile,
    index: number,
    kind: Loaded['kind'] = 'file',
    reference?: MoleculeData,
  ) {
    setImporting(false);
    const apply = () => void loadFile(file, index, kind, reference);
    if (manual)
      setPrompt({ title: t('board.replaceTitle'), body: t('board.replaceBody', { label: file.name }), apply });
    else apply();
  }
  function choosePoint(point: Point) {
    if (!point.xyz) return;
    const label = (point.label || '数据点 ' + point.x).replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ');
    try {
      let reference: MoleculeData | undefined;
      if (point.moleculeIndex !== undefined) {
        const item = parseQcl(run?.code ?? '').molecules[point.moleculeIndex];
        if (!item?.structure) throw new Error('找不到结果引用的原始分子。');
        reference = buildMolecule(item.structure, {
          sourceKind: 'qcl',
          sourceLabel: label,
          totalCharge: item.charge,
          multiplicity: item.spin + 1,
        });
      }
      importStructure(parseStudioFile(label + '.xyz', point.xyz), 0, 'result', reference);
    } catch (e) {
      setNotice('无法载入此数据点的结构。' + errorMessage(e));
    }
  }

  /** StrictMode 第二次挂载不重复弹出确认；文件的第一次异步加载若已清理则重新接管。 */
  useEffect(() => {
    if (!injection) return;
    const i = injection;
    useAppStore.getState().clearInjection();
    if (i.format === 'qcl') {
      replaceCode(i.content, i.history ? { code: i.content, result: i.history, fromAgent: true } : undefined);
    } else {
      try {
        importStructure(parseStudioFile(draftFileName(i), i.content), 0);
      } catch (e) {
        setNotice('Agent 结构无法载入。' + errorMessage(e));
      }
    }
  }, [injection]);

  const write = () => {
    if (!current) return;
    try {
      replaceCode(singlePointProgram(current));
    } catch (e) {
      setNotice(errorMessage(e));
    }
  };
  const start = () => {
    if (running) {
      void execution.cancel();
      return;
    }
    const apply = () => {
      setCollapsed(false);
      void execution.start();
    };
    if (detached || Object.keys(preview.parameters).length) {
      setPrompt({
        title: '运行左侧原始代码？',
        label: '运行源码',
        body: '右侧的独立结构和预览滑块不会改写程序。计算会使用左侧源码中的分子和参数。',
        apply,
      });
    } else apply();
  };
  const layout = hidden ? 'visual' : enlarged ? 'large' : 'split';
  const label =
    source?.kind === 'board'
      ? '手绘结构'
      : source?.kind === 'file'
        ? source.file.name
        : source?.kind === 'result'
          ? '结果 · ' + source.file.name
          : program.trim()
            ? '跟随 QCL'
            : '自由绘制';
  return (
    <div className={`molecule-studio${embedded ? ' molecule-studio--embedded' : ''}`} data-testid="molecule-studio">
      {!embedded ? (
        <TopBar
          blocked={blocked}
          actions={
            <>
              <button className="btn" type="button" onClick={() => setImporting(true)}>
                上传文件
              </button>
              <ExportMenu code={program} current={blocked ? null : current} />
            </>
          }
        />
      ) : null}
      <div
        className="studio-work"
        data-layout={layout}
        style={{ gridTemplateColumns: hidden ? '1fr' : left + 'fr auto ' + (100 - left) + 'fr' }}
      >
        <div
          className="studio-column studio-left"
          hidden={hidden}
          data-collapsed={collapsed}
          style={{ gridTemplateRows: collapsed ? 'minmax(0,1fr) auto' : editor + 'fr auto ' + (100 - editor) + 'fr' }}
        >
          <QclTab
            code={program}
            preview={preview}
            change={change}
            sample={(v) => replaceCode(v)}
            run={start}
            modify={() => setProblem('')}
            running={running}
            detached={detached}
            stopping={running && (!run?.result.run_id || execution.cancelling)}
            repeat={run?.code === program && run.result.status === 'ok'}
            collapse={() => {
              setHidden(true);
              setEnlarged(false);
            }}
          />
          {collapsed ? (
            <button className="btn studio-expand-results" onClick={() => setCollapsed(false)}>
              展开计算结果
            </button>
          ) : (
            <>
              <Splitter initial={defaultEditor} value={editor} onChange={setEditor} label="调整代码和结果高度" />
              <div className="studio-output">
                {execution.issue && (
                  <div role="status" className="studio-info">
                    {execution.issue}
                  </div>
                )}
                {run?.fromAgent && <div className="studio-info">Agent 历史结果 · 未重新运行</div>}
                <ResultsPanel
                  key={(run?.result.run_id ?? '') + run?.result.status}
                  result={run?.result ?? null}
                  empty={!program.trim() && !detached ? <QuickStart load={(code) => replaceCode(code)} /> : undefined}
                  origin={run && !run.fromAgent && run.result.run_id ? '隔离 CPU' : undefined}
                  stale={!!run && run.code !== program}
                  onPoint={choosePoint}
                  onFix={
                    run?.code === program
                      ? () => setProblem(run.result.stderr || run.result.stdout || '执行未成功')
                      : undefined
                  }
                  onCollapse={() => setCollapsed(true)}
                />
              </div>
            </>
          )}
        </div>
        {!hidden && <Splitter vertical initial={50} value={left} onChange={setLeft} label="调整代码和画板宽度" />}
        <div className="studio-right">
          {notice && (
            <div className="studio-info" role="alert">
              {notice}
              <button className="btn btn-ghost" onClick={() => setNotice('')}>
                关闭
              </button>
            </div>
          )}
          {!detached && (preview.stale || preview.error) && (
            <div className="studio-info" role="status">
              {preview.error || t('qcl.staleNote')}
            </div>
          )}
          <div
            className="studio-column studio-structures"
            style={{
              gridTemplateRows: hidden || enlarged ? 'minmax(0,1fr)' : board + 'fr auto ' + (100 - board) + 'fr',
            }}
          >
            <BoardTab
              value={active}
              onEdit={onEdit}
              stale={blocked}
              tools={
                <div className="studio-source">
                  {hidden && (
                    <button className="btn" onClick={() => setHidden(false)}>
                      展开代码区
                    </button>
                  )}
                  <strong title={label}>{label}</strong>
                  {source && source.kind !== 'board' && source.file.structures.length > 1 && (
                    <select
                      className="select"
                      value={source.index}
                      aria-label="当前结构帧"
                      onChange={(e) => void loadFile(source.file, Number(e.target.value), source.kind)}
                    >
                      {source.file.structures.map((frame, i) => (
                        <option key={i} value={i}>
                          {i + 1} / {source.file.structures.length} · {frame.name || '结构'}
                        </option>
                      ))}
                    </select>
                  )}
                  {loading && <span role="status">载入中…</span>}
                  {detached && program.trim() && (
                    <button
                      className="btn btn-ghost"
                      onClick={() => {
                        if (manual)
                          setPrompt({
                            title: '恢复跟随 QCL？',
                            body: '放弃当前手绘修改，恢复代码中的分子。',
                            apply: follow,
                          });
                        else follow();
                      }}
                    >
                      恢复跟随 QCL
                    </button>
                  )}
                  {detached && (
                    <button className="btn" disabled={blocked || !current} onClick={write}>
                      写入 QCL
                    </button>
                  )}
                </div>
              }
              enlarged={enlarged}
              onEnlarge={() => {
                if (hidden) setHidden(false);
                setEnlarged((v) => !v);
              }}
              separator={
                !hidden && !enlarged ? (
                  <Splitter value={board} initial={56} onChange={setBoard} label="调整画板与预览高度" />
                ) : null
              }
            />
          </div>
        </div>
      </div>
      {importing && <ImportDialog onClose={() => setImporting(false)} onImport={importStructure} />}
      {problem !== null && <AgentDialog problem={problem} detached={detached} close={() => setProblem(null)} />}
      {prompt && (
        <ConfirmDialog
          title={prompt.title}
          body={prompt.body}
          cancelLabel={t('common.cancel')}
          confirmLabel={prompt.label ?? t('common.replace')}
          onConfirm={() => {
            setPrompt(null);
            prompt.apply();
          }}
          onCancel={() => setPrompt(null)}
        />
      )}
    </div>
  );
}
