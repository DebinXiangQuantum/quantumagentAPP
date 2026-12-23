/**
 * 关键交互测试（jsdom）。Ketcher 与 3Dmol.js 依赖真实浏览器的画布/WebGL，这里用替身：
 * - Ketcher 替身记录 setMolecule 的内容，并像真实画板一样触发 change 事件；
 * - 3D 预览替身只显示原子数与是否“自动生成”。
 * 化学运算（解析、成键推断、OpenChemLib）走真实实现。
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { EditorView } from 'codemirror';
import { ApiError } from '../../api/client';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => {
  const EMPTY = '\n  Ketcher\n\n  0  0  0  0  0  0  0  0  0  0999 V2000\nM  END\n';
  const state = {
    molfile: EMPTY,
    listeners: [] as Array<() => void>,
    setMoleculeCalls: [] as string[],
  };
  const atomCount = () => Number.parseInt(state.molfile.split('\n')[3]?.slice(0, 3) ?? '0', 10) || 0;
  const ketcher = {
    editor: {
      subscribe: (_event: string, fn: () => void) => {
        state.listeners.push(fn);
        return { handler: fn };
      },
      unsubscribe: () => undefined,
      struct: () => ({ atoms: { size: atomCount() } }),
    },
    changeEvent: {
      remove: (handler: () => void) => {
        state.listeners = state.listeners.filter((listener) => listener !== handler);
      },
    },
    getMolfile: async () => state.molfile,
    setMolecule: async (m: string) => {
      state.setMoleculeCalls.push(m);
      state.molfile = m;
      state.listeners.forEach((fn) => fn());
    },
    indigo: { dearomatize: async (s: unknown) => s },
    formatterFactory: { create: () => ({ getStructureFromStructAsync: async () => state.molfile }) },
  };
  const reset = () => {
    state.molfile = EMPTY;
    state.listeners = [];
    state.setMoleculeCalls = [];
  };
  return { state, ketcher, reset };
});

vi.mock('./components/board/KetcherBoard', () => ({
  KetcherBoard: ({ onReady }: { onReady: (k: unknown) => void }) => {
    useEffect(() => onReady(fake.ketcher), [onReady]);
    return <div data-testid="ketcher-board" />;
  },
}));

vi.mock('./components/viewer/Molecule3DViewer', () => ({
  Molecule3DViewer: ({
    molecule,
  }: {
    molecule: { atoms: unknown[]; coords: number[][]; geometryGenerated: boolean } | null;
  }) => (
    <div data-testid="viewer3d">
      {molecule
        ? `atoms:${molecule.atoms.length}${molecule.geometryGenerated ? ' generated' : ''} | lastZ:${molecule.coords[molecule.coords.length - 1]?.[2]}`
        : 'empty'}
    </div>
  ),
}));

import './test/setup';
import { useUiStore } from '../../store/uiStore';
import MoleculeStudio from './MoleculeStudio';
import { SAMPLE_FILES } from './samples';
import { clearStudioSession, useAppStore } from './store/appStore';

import { setApi } from '../../api';
import { createFakeApi } from '../../test/fakeApi';
import { useAppStore as useChat } from '../../store/appStore';
import { QCL_SAMPLES } from './samples';

const panel = (_id: string) => document.querySelector<HTMLElement>('.molecule-studio')!;
const editor = () => EditorView.findFromDOM(panel('qcl').querySelector('.cm-editor') as HTMLElement)!;
const reset = () => {
  fake.reset();
  clearStudioSession();
  setApi(createFakeApi());
};
beforeEach(reset);
afterEach(() => vi.restoreAllMocks());

async function chooseSample(fileName: string) {
  fireEvent.click(screen.getByRole('button', { name: '上传文件' }));
  fireEvent.change(screen.getByLabelText(/试用示例/), { target: { value: fileName } });
  fireEvent.click(await screen.findByRole('button', { name: '导入到画板' }));
}
async function openCode(text: string) {
  const el = await screen.findByLabelText('载入示例程序', {}, { timeout: 8000 });
  expect(el).toBeVisible();
  act(() => editor().dispatch({ changes: { from: 0, to: editor().state.doc.length, insert: text } }));
}
describe('合一工作台', () => {
  it('查看历史扫描点沿用原拓扑，不自动计算，下载快照含该点坐标', async () => {
    const api = createFakeApi();
    setApi(api);
    const start = vi.spyOn(api, 'startStudioRun');
    // Windows 输入在 CodeMirror 内显示为 LF。未编辑前要保留原始代码与运行快照。
    const content = QCL_SAMPLES.find((f) => f.fileName === 'n2_curve.py')!.content.replace(/\r?\n/g, '\r\n');
    const line =
      'QAP_SERIES ' +
      JSON.stringify({
        title: 'N₂',
        xLabel: 'Å',
        yLabel: 'Ha',
        points: [{ x: 1.9, y: -108.456724183, label: '1.9 Å', xyz: '2\nN2\nN 0 0 0\nN 0 0 1.9\n', moleculeIndex: 0 }],
      });
    useAppStore.getState().injectFromAgent({
      format: 'qcl',
      label: 'history',
      content,
      history: { run_id: 'r', stdout: line, stderr: '', status: 'ok' },
    });
    render(<MoleculeStudio />);
    fireEvent.click(await screen.findByRole('button', { name: /选择数据点 1/ }));
    await waitFor(() => expect(useAppStore.getState().current?.molecule.coords[1][2]).toBe(1.9), { timeout: 4000 });
    expect(start).not.toHaveBeenCalled();
    expect(useAppStore.getState().current?.molecule.bonds).toEqual([{ a: 0, b: 1, order: 3 }]);
    expect(useAppStore.getState().program).toBe(content);
    expect(screen.getByRole('button', { name: '重新运行' })).toBeVisible();
  });
  it('空白页可先让 Agent 写代码，或只载入示例，均不自动提交计算', async () => {
    const api = createFakeApi();
    setApi(api);
    const submit = vi.spyOn(api, 'startStudioRun');
    render(<MoleculeStudio />);
    fireEvent.click(screen.getByRole('button', { name: '让 Agent 写代码' }));
    expect(screen.getByLabelText('修改要求')).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    fireEvent.click(screen.getByRole('button', { name: /噻吩链长与能隙/ }));
    expect(useAppStore.getState().program).toContain('qcl.Molecule(');
    expect(submit).not.toHaveBeenCalled();
  });
  it('主界面切换主题仍写入平台偏好', async () => {
    useUiStore.getState().setTheme('dark');
    render(<MoleculeStudio />);
    fireEvent.click(screen.getByRole('button', { name: /护眼/ }));
    expect(document.documentElement.dataset.theme).toBe('sepia');
    expect(localStorage.getItem('qap.theme')).toBe('sepia');
  });
  it('同屏显示代码、可编辑画板与唯一的 3D 预览，收起代码不销毁结构', async () => {
    render(<MoleculeStudio />);
    expect(await screen.findByLabelText('载入示例程序')).toBeVisible();
    expect(screen.getAllByTestId('viewer3d')).toHaveLength(1);
    expect(screen.getByTestId('ketcher-board')).toBeVisible();
    expect(screen.queryByRole('tab', { name: '上传文件' })).toBeNull();
    expect(screen.getByRole('button', { name: '运行代码' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '收起代码区' }));
    expect(screen.getByTestId('ketcher-board')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '展开代码区' }));
    expect(fake.state.listeners).toHaveLength(1);
  });
  it('运行只提交当前文本，轮询完成后展示结果；编辑后保留结果并注明已过期', async () => {
    const api = createFakeApi();
    setApi(api);
    const start = vi.fn(async () => ({ run_id: 'a', status: 'running' as const, stdout: '', stderr: '' }));
    api.startStudioRun = start;
    api.getStudioRun = vi.fn(async () => ({ run_id: 'a', status: 'ok' as const, stdout: 'exact result', stderr: '' }));
    render(<MoleculeStudio />);
    await openCode('print(123)\n');
    fireEvent.click(screen.getByRole('button', { name: '运行代码' }));
    expect(start).toHaveBeenCalledWith('print(123)\n');
    await waitFor(() => expect(screen.getByLabelText('标准输出')).toHaveTextContent('exact result'), { timeout: 4000 });
    await openCode('print(456)');
    expect(screen.getByText(/已过期/)).toBeVisible();
    expect(start).toHaveBeenCalledTimes(1);
  });
  it('提交被限流时保留上一次计算结果并给出提示', async () => {
    const api = createFakeApi();
    setApi(api);
    api.startStudioRun = vi.fn(async () => ({ run_id: 'ok', status: 'running' as const, stdout: '', stderr: '' }));
    api.getStudioRun = vi.fn(async () => ({ run_id: 'ok', status: 'ok' as const, stdout: 'last result', stderr: '' }));
    render(<MoleculeStudio />);
    await openCode('print(123)\n');
    fireEvent.click(screen.getByRole('button', { name: '运行代码' }));
    await waitFor(() => expect(screen.getByLabelText('标准输出')).toHaveTextContent('last result'), { timeout: 4000 });
    api.startStudioRun = vi.fn(async () => {
      throw new ApiError(429, '已有计算运行中，请稍后重试。(quota_exceeded)', 3);
    });
    fireEvent.click(screen.getByRole('button', { name: '重新运行' }));
    await waitFor(() => expect(screen.getByText(/已保留上一次计算结果/)).toBeVisible());
    expect(screen.getByLabelText('标准输出')).toHaveTextContent('last result');
    expect(screen.getByText('计算完成')).toBeVisible();
    expect(screen.queryByText('计算失败')).toBeNull();
  });
  it('刷新页面后保留代码、结果与画板结构', async () => {
    const api = createFakeApi();
    setApi(api);
    api.startStudioRun = vi.fn(async () => ({ run_id: 'refresh', status: 'running' as const, stdout: '', stderr: '' }));
    api.getStudioRun = vi.fn(async () => ({ run_id: 'refresh', status: 'ok' as const, stdout: 'kept result', stderr: '' }));
    const { unmount } = render(<MoleculeStudio />);
    await openCode('print(refresh)\n');
    fireEvent.click(screen.getByRole('button', { name: '运行代码' }));
    await waitFor(() => expect(screen.getByLabelText('标准输出')).toHaveTextContent('kept result'), { timeout: 4000 });
    act(() => window.dispatchEvent(new Event('pagehide')));
    unmount();
    // 模拟刷新：内存态清空，仅从会话缓存恢复。
    useAppStore.setState(useAppStore.getInitialState());
    const { rehydrateStudio } = await import('./store/appStore');
    rehydrateStudio();
    render(<MoleculeStudio />);
    expect(await screen.findByLabelText('标准输出')).toHaveTextContent('kept result');
    expect(editor().state.doc.toString()).toBe('print(refresh)\n');
    expect(screen.getByRole('button', { name: '重新运行' })).toBeVisible();
  });
  it('等待中可停止计算', async () => {
    const api = createFakeApi();
    setApi(api);
    api.startStudioRun = async () => ({ run_id: 'stop', status: 'running', stdout: '', stderr: '' });
    api.cancelStudioRun = vi.fn(async () => ({ run_id: 'stop', status: 'cancelled' as const, stdout: '', stderr: '' }));
    render(<MoleculeStudio />);
    await openCode('print(1)');
    fireEvent.click(screen.getByRole('button', { name: '运行代码' }));
    const stop = await screen.findByRole('button', { name: '停止运行' });
    await waitFor(() => expect(stop).toBeEnabled());
    fireEvent.click(stop);
    await waitFor(() => expect(api.cancelStudioRun).toHaveBeenCalledWith('stop'));
    expect(await screen.findByText(/任务已取消/)).toBeVisible();
  });
  it('让 Agent 修改先收集要求，确认发送前不会调模型或运行代码', async () => {
    const send = vi.spyOn(useChat.getState(), 'sendMessage').mockResolvedValue();
    render(<MoleculeStudio />);
    await openCode('print(321)');
    fireEvent.click(screen.getByRole('button', { name: '让 Agent 修改' }));
    expect(send).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('修改要求'), { target: { value: '绘制能量曲线' } });
    fireEvent.click(screen.getByRole('button', { name: '发送修改要求' }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0][0]).toContain('print(321)');
    expect(send.mock.calls[0][0]).toContain('绘制能量曲线');
  });
  it('示例覆盖五组有机任务，基础示例都包含真实输出', () => {
    expect(QCL_SAMPLES.filter((x) => x.fileName.startsWith('organic_'))).toHaveLength(8);
    for (const f of QCL_SAMPLES) {
      expect(f.content).toMatch(/plan\.run\(/);
      expect(f.content).toContain('print(');
      expect(f.content).not.toContain('mq02');
    }
  });
  it('Agent 推送的坐标进入同一画板，离开时解除监听', async () => {
    const host = render(<MoleculeStudio />);
    const water = SAMPLE_FILES.find((f) => f.fileName === 'water.xyz')!;
    act(() => useAppStore.getState().injectFromAgent({ format: 'xyz', content: water.content, label: '水分子' }));
    await waitFor(() => expect(screen.getByTestId('viewer3d')).toHaveTextContent('atoms:3'), { timeout: 3500 });
    expect(fake.state.setMoleculeCalls.length).toBeGreaterThan(0);
    expect(screen.getByText(/水分子.xyz/)).toBeVisible();
    host.unmount();
    expect(Reflect.get(window, 'ketcher')).toBeUndefined();
    expect(fake.state.listeners).toHaveLength(0);
  });
  it('往返对话后保留导入与已编辑结构，Agent 程序替换前仍需确认', async () => {
    const first = render(<MoleculeStudio />);
    await chooseSample('water.xyz');
    await waitFor(() => expect(useAppStore.getState().current?.molecule.atoms).toHaveLength(3));
    first.unmount();
    fake.reset();
    const second = render(<MoleculeStudio />);
    await waitFor(() => expect(useAppStore.getState().current?.molecule.atoms).toHaveLength(3));
    expect(screen.getByText('water.xyz')).toBeVisible();
    act(() => fake.state.listeners.forEach((listener) => listener()));
    await waitFor(() => expect(useAppStore.getState().current?.molecule.atoms).toHaveLength(3));
    second.unmount();
    fake.reset();
    useAppStore.getState().injectFromAgent({ format: 'qcl', content: 'print("new")', label: '程序' });
    render(<MoleculeStudio />);
    fireEvent.click(await screen.findByRole('button', { name: '取消' }));
    await waitFor(() => expect(useAppStore.getState().current?.molecule.atoms).toHaveLength(3));
    expect(useAppStore.getState().program).toBe('');
  });
  it('导入、切换多帧保留原始坐标；用户代码不被覆盖', async () => {
    render(<MoleculeStudio />);
    await openCode('print(133)');
    await chooseSample('n2_scan.xyz');
    const selector = await screen.findByLabelText('当前结构帧');
    fireEvent.change(selector, { target: { value: '4' } });
    await waitFor(() => expect(screen.getByTestId('viewer3d')).toHaveTextContent('atoms:2'));
    expect(screen.getByTestId('viewer3d')).not.toHaveTextContent('generated');
    expect(editor().state.doc.toString()).toEqual('print(133)');
    expect(screen.getByRole('button', { name: '写入 QCL' })).toBeVisible();
  });
  it('手动绘图后导入需确认，取消不丢失当前编辑', async () => {
    render(<MoleculeStudio />);
    const water = SAMPLE_FILES.find((s) => s.fileName === 'water.sdf')!.content.split('$$$$')[0];
    await act(async () => {
      await fake.ketcher.setMolecule(water);
    });
    await waitFor(() => expect(screen.getByTestId('viewer3d')).toHaveTextContent('atoms:3'), { timeout: 8000 });
    await chooseSample('n2.xyz');
    const dialog = await screen.findByRole('dialog', { name: /替换/ });
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.getByTestId('viewer3d')).toHaveTextContent('atoms:3');
  });
});
describe('标签 1：画板', () => {
  it('画板变化后自动生成 3D（含补全的氢）', async () => {
    render(<MoleculeStudio />);
    const benzene2D = SAMPLE_FILES.find((s) => s.fileName === 'benzene.sdf')!.content.split('$$$$')[0];
    // 只保留 6 个碳与 6 根环上的键，模拟画板上的 2D 苯（无显式氢）
    const lines = benzene2D.split('\n');
    const heavy = [
      'benzene',
      '  Ketcher',
      '',
      '  6  6  0  0  0  0  0  0  0  0999 V2000',
      ...lines.slice(4, 10),
      ...lines.slice(16, 22),
      'M  END',
    ].join('\n');
    await act(async () => {
      await fake.ketcher.setMolecule(heavy);
    });
    await waitFor(
      () => expect(within(panel('board')).getByTestId('viewer3d')).toHaveTextContent('atoms:12 generated'),
      {
        timeout: 8000,
      },
    );
    expect(within(panel('board')).getByText('自动生成的几何结构，不是量化优化结果')).toBeInTheDocument();
    expect(within(panel('board')).getByText('电子数 42')).toBeInTheDocument();
  });

  it('自旋多重度与电子数奇偶不匹配时提示', async () => {
    render(<MoleculeStudio />);
    const water = SAMPLE_FILES.find((s) => s.fileName === 'water.sdf')!.content.split('$$$$')[0];
    await act(async () => {
      await fake.ketcher.setMolecule(water);
    });
    await waitFor(() => expect(within(panel('board')).getByText('电子数 10')).toBeInTheDocument(), { timeout: 8000 });
    fireEvent.change(within(panel('board')).getByLabelText('自旋多重度'), { target: { value: '2' } });
    expect(within(panel('board')).getByText(/与自旋多重度 2 不匹配/)).toBeInTheDocument();
  });
});

describe('标签 2：QCL 代码', () => {
  const loadSample = async (fileName: string) => {
    // QCL 标签的编辑器代码按需加载，首次可能稍慢
    const select = await screen.findByLabelText('载入示例程序', {}, { timeout: 8000 });
    fireEvent.change(select, { target: { value: fileName } });
    await waitFor(() => expect(panel('qcl').querySelector('.cm-content')?.textContent).toContain('qcl.Molecule'));
  };

  it('截图示例：解析出 N₂，键长参数 d 默认取 compile() 的 1.1，拖动滑块只改 3D', async () => {
    render(<MoleculeStudio />);
    expect(screen.getByRole('button', { name: '运行代码' })).toBeDisabled();
    await loadSample('n2_point.py');
    const p = panel('qcl');
    await waitFor(() => expect(within(p).getByTestId('viewer3d')).toHaveTextContent('atoms:2 | lastZ:1.1'));
    expect(within(p).getByText('cc-pvdz')).toBeInTheDocument();
    expect(within(p).getByText(/默认值 1.1，取自 compile\(\) 的实参/)).toBeInTheDocument();
    await waitFor(() => expect(fake.state.setMoleculeCalls.length).toBeGreaterThan(0));
    const svgBefore = fake.state.molfile;

    fireEvent.change(within(p).getByRole('slider'), { target: { value: '2' } });
    await waitFor(() => expect(within(p).getByTestId('viewer3d')).toHaveTextContent('lastZ:2'));
    expect(fake.state.molfile).toBe(svgBefore);
  });

  it('解离曲线：for 循环的 8 个键长做成离散滑块', async () => {
    render(<MoleculeStudio />);
    await loadSample('n2_curve.py');
    const p = panel('qcl');
    await waitFor(() => expect(within(p).getByText('for 循环遍历的序列：第 1 / 8 个')).toBeInTheDocument());
    fireEvent.change(within(p).getByRole('slider'), { target: { value: '6' } });
    await waitFor(() => expect(within(p).getByTestId('viewer3d')).toHaveTextContent('lastZ:1.9'));
  });

  it('多个分子可切换；送到画板沿用 QCL 给出的坐标', async () => {
    render(<MoleculeStudio />);
    await loadSample('reaction_energy.py');
    const p = panel('qcl');
    const select = await within(p).findByLabelText('选择分子');
    expect(within(select).getAllByRole('option')).toHaveLength(2);
    fireEvent.change(select, { target: { value: within(select).getAllByRole('option')[1].getAttribute('value') } });
    await waitFor(() => expect(within(p).getByText('1（多重度 2）')).toBeInTheDocument());
    await waitFor(() => expect(within(p).getByTestId('viewer3d')).toHaveTextContent('atoms:1'));

    fireEvent.change(select, { target: { value: within(select).getAllByRole('option')[0].getAttribute('value') } });
    await waitFor(() => expect(fake.state.setMoleculeCalls.length).toBeGreaterThan(0));
    await waitFor(() =>
      expect(within(panel('board')).getByTestId('viewer3d')).toHaveTextContent('atoms:2 | lastZ:0.74'),
    );
  });

  it('错误代码给出带行号的解析提示', async () => {
    render(<MoleculeStudio />);
    await screen.findByLabelText('载入示例程序', {}, { timeout: 8000 });
    // 直接在编辑器里输入有问题的代码
    const view = EditorView.findFromDOM(panel('qcl').querySelector('.cm-editor') as HTMLElement)!;
    act(() => {
      view.dispatch({
        changes: { from: 0, insert: 'import qcl\nm = qcl.Molecule("H 0 0 0; H 0 0 0.74", "sto-3g", unit="nm")\n' },
      });
    });
    await waitFor(() => expect(within(panel('qcl')).getByText(/第 2 行：unit 只能是/)).toBeInTheDocument());
  });

  it('代码出错或删掉分子定义时保留上一次的预览；修正后恢复，清空后不再保留', async () => {
    render(<MoleculeStudio />);
    await loadSample('n2_point.py');
    const p = panel('qcl');
    const button = screen.getByTestId('studio-send-to-chat');
    await waitFor(() => expect(button).toBeEnabled());
    const svgBefore = fake.state.molfile;
    const staleNote = () => within(p).queryByText(/上一次成功解析的结果/);

    const view = EditorView.findFromDOM(p.querySelector('.cm-editor') as HTMLElement)!;
    const replace = (from: string, to: string) =>
      act(() => {
        const at = view.state.doc.toString().indexOf(from);
        view.dispatch({ changes: { from: at, to: at + from.length, insert: to } });
      });

    // 把第二个原子改成不存在的元素：给出错误，预览保持原样，且不能送到画板
    replace('N 0 0 {d}', 'Q 0 0 {d}');
    await waitFor(() => expect(within(p).getByText(/无法识别的元素“Q”/)).toBeInTheDocument());
    expect(staleNote()).toBeInTheDocument();
    expect(within(p).getByTestId('viewer3d')).toHaveTextContent('atoms:2 | lastZ:1.1');
    expect(within(p).getByText('cc-pvdz')).toBeInTheDocument();
    expect(fake.state.molfile).toBe(svgBefore);
    expect(button).toBeDisabled();

    // 改回来：提示消失，可以再送到画板
    replace('Q 0 0 {d}', 'N 0 0 {d}');
    await waitFor(() => expect(staleNote()).toBeNull());
    await waitFor(() => expect(button).toBeEnabled());

    // 注释掉分子定义：同样保留上一次的结果
    replace('    mol = qcl.Molecule', '    # mol = qcl.Molecule');
    await waitFor(() => expect(within(p).getByText(/没有找到 qcl\.Molecule/)).toBeInTheDocument());
    expect(staleNote()).toBeInTheDocument();
    expect(within(p).getByTestId('viewer3d')).toHaveTextContent('atoms:2 | lastZ:1.1');

    // 清空代码表示重新开始：不再显示旧结果
    fireEvent.click(within(p).getByRole('button', { name: '清空' }));
    await waitFor(() => expect(within(p).getByTestId('viewer3d')).toHaveTextContent('empty'));
    expect(staleNote()).toBeNull();
    expect(useAppStore.getState().current).toBeNull();
  });
});
