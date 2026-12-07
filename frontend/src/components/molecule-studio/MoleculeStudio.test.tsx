/**
 * 关键交互测试（jsdom）。Ketcher 与 3Dmol.js 依赖真实浏览器的画布/WebGL，这里用替身：
 * - Ketcher 替身记录 setMolecule 的内容，并像真实画板一样触发 change 事件；
 * - 3D 预览替身只显示原子数与是否“自动生成”。
 * 化学运算（解析、成键推断、OpenChemLib）走真实实现。
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EditorView } from 'codemirror';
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
import { useAppStore } from './store/appStore';

const panel = (id: string) => document.getElementById(`panel-${id}`)!;

async function chooseSample(fileName: string) {
  const select = within(panel('upload')).getByLabelText('使用示例文件');
  fireEvent.change(select, { target: { value: fileName } });
  await waitFor(() => expect(within(panel('upload')).getByText('文件信息')).toBeInTheDocument());
}

describe('页面与标签', () => {
  beforeEach(() => {
    fake.reset();
    useAppStore.setState({ activeTab: 'board', handoff: null, injection: null, qclDraft: null, uploadDraft: null });
  });
  afterEach(() => vi.useRealTimers());

  it('默认进入画板标签，三个标签可以切换，切换后内容保留', async () => {
    const user = userEvent.setup();
    render(<MoleculeStudio />);
    expect(screen.getByRole('tab', { name: /画板/ })).toHaveAttribute('aria-selected', 'true');
    expect(panel('board')).toBeVisible();

    await user.click(screen.getByRole('tab', { name: /上传文件/ }));
    expect(panel('upload')).toBeVisible();
    expect(panel('board')).not.toBeVisible();
    await chooseSample('water.xyz');

    await user.click(screen.getByRole('tab', { name: /画板/ }));
    await user.click(screen.getByRole('tab', { name: /上传文件/ }));
    expect(within(panel('upload')).getByText('water.xyz', { selector: 'dd' })).toBeInTheDocument();
  });

  it('Agent 推送结构文件后跳到上传标签并真实载入文件', async () => {
    render(<MoleculeStudio />);
    const water = SAMPLE_FILES.find((s) => s.fileName === 'water.xyz')!.content;
    act(() => {
      useAppStore.getState().injectFromAgent({ format: 'xyz', content: water, label: '水分子' });
    });
    await waitFor(() => expect(screen.getByRole('tab', { name: /上传文件/ })).toHaveAttribute('aria-selected', 'true'));
    await waitFor(() => expect(within(panel('upload')).getByText('文件信息')).toBeInTheDocument());
    expect(within(panel('upload')).getByText('水分子.xyz', { selector: 'dd' })).toBeInTheDocument();
    expect(within(panel('upload')).getByText('已从对话载入文件「水分子.xyz」')).toBeInTheDocument();
  });

  it('方向键切换标签', async () => {
    const user = userEvent.setup();
    render(<MoleculeStudio />);
    screen.getByRole('tab', { name: /画板/ }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: /QCL 代码/ })).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{End}');
    expect(screen.getByRole('tab', { name: /上传文件/ })).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Home}');
    expect(screen.getByRole('tab', { name: /画板/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('离开画板时清理编辑器引用、结构监听和当前标签', async () => {
    const view = render(<MoleculeStudio />);
    await userEvent.click(screen.getByRole('tab', { name: /上传文件/ }));
    expect(fake.state.listeners).toHaveLength(1);
    view.unmount();
    expect(Reflect.get(window, 'ketcher')).toBeUndefined();
    expect(fake.state.listeners).toHaveLength(0);
    expect(useAppStore.getState().activeTab).toBe('board');
  });

  it('切换主题会更新 <html data-theme> 并记住选择', async () => {
    const user = userEvent.setup();
    useUiStore.getState().setTheme('dark');
    render(<MoleculeStudio />);
    await user.click(screen.getByRole('button', { name: /护眼/ }));
    expect(document.documentElement.dataset.theme).toBe('sepia');
    expect(localStorage.getItem('qap.theme')).toBe('sepia');
  });
});

describe('标签 3：上传文件', () => {
  beforeEach(() => {
    fake.reset();
    useAppStore.setState({ activeTab: 'upload', handoff: null, injection: null, uploadDraft: null, qclDraft: null });
  });

  it('选择示例 N₂：显示文件信息、2D 结构与 3D 预览', async () => {
    render(<MoleculeStudio />);
    await chooseSample('n2.xyz');
    const p = panel('upload');
    expect(within(p).getByText('XYZ')).toBeInTheDocument();
    await waitFor(() => expect(p.querySelector('.structure2d svg')).not.toBeNull());
    await waitFor(() => expect(within(p).getByTestId('viewer3d')).toHaveTextContent('atoms:2'));
    expect(within(p).getByText('N₂')).toBeInTheDocument();
  });

  it('多帧文件可以切换分子', async () => {
    render(<MoleculeStudio />);
    await chooseSample('n2_scan.xyz');
    const p = panel('upload');
    expect(within(p).getByText(/文件中共有 5 个分子/)).toBeInTheDocument();
    const indexSelect = within(p).getByLabelText(/分子 ·/);
    fireEvent.change(indexSelect, { target: { value: '4' } });
    await waitFor(() => expect(within(p).getByText(/第 5 个/, { selector: '.area-title' })).toBeInTheDocument());
  });

  it('上传损坏的文件：显示中文错误，当前预览不变', async () => {
    const user = userEvent.setup();
    render(<MoleculeStudio />);
    await chooseSample('water.xyz');
    const p = panel('upload');
    const input = p.querySelector('input[type=file]') as HTMLInputElement;
    await user.upload(input, new File(['3\nc\nO 0 0 0\n'], 'broken.xyz'));
    await waitFor(() => expect(within(p).getByRole('alert')).toHaveTextContent('无法解析「broken.xyz」'));
    expect(within(p).getByRole('alert')).toHaveTextContent('当前预览保持不变');
    expect(within(p).getByText('water.xyz', { selector: 'dd' })).toBeInTheDocument();
  });

  it('超过 1 MB 的文件被拒绝', async () => {
    const user = userEvent.setup();
    render(<MoleculeStudio />);
    const input = panel('upload').querySelector('input[type=file]') as HTMLInputElement;
    await user.upload(input, new File(['x'.repeat(1024 * 1024 + 1)], 'big.xyz'));
    await waitFor(() => expect(within(panel('upload')).getByRole('alert')).toHaveTextContent('超过 1 MB'));
  });

  it('「在画板中编辑」：跳到画板，载入同一分子并沿用文件的 3D 坐标', async () => {
    const user = userEvent.setup();
    render(<MoleculeStudio />);
    await chooseSample('benzene.xyz');
    const button = within(panel('upload')).getByRole('button', { name: /在画板中编辑/ });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(screen.getByRole('tab', { name: /画板/ })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(fake.state.setMoleculeCalls).toHaveLength(1));
    expect(fake.state.setMoleculeCalls[0]).toContain('V2000');
    await waitFor(() => expect(within(panel('board')).getByTestId('viewer3d')).toHaveTextContent('atoms:12'));
    // 沿用文件坐标：不是自动生成的
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    expect(within(panel('board')).getByTestId('viewer3d')).not.toHaveTextContent('generated');
  });

  it('画板非空时先确认是否替换', async () => {
    const user = userEvent.setup();
    render(<MoleculeStudio />);
    await act(async () => {
      await fake.ketcher.setMolecule(SAMPLE_FILES.find((s) => s.fileName === 'water.sdf')!.content.split('$$$$')[0]);
    });
    fake.state.setMoleculeCalls = [];
    await user.click(screen.getByRole('tab', { name: /上传文件/ }));
    await chooseSample('n2.xyz');
    const button = within(panel('upload')).getByRole('button', { name: /在画板中编辑/ });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    const dialog = await screen.findByRole('dialog', { name: '替换画板上的结构？' });
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fake.state.setMoleculeCalls).toHaveLength(0);
  });
});

describe('标签 1：画板', () => {
  beforeEach(() => {
    fake.reset();
    useAppStore.setState({ activeTab: 'board', handoff: null, injection: null, qclDraft: null, uploadDraft: null });
  });

  it('画板变化后自动生成 3D（含补全的氢）', async () => {
    render(<MoleculeStudio />);
    const benzene2D = SAMPLE_FILES.find((s) => s.fileName === 'benzene.sdf')!.content.split('$$$$')[0];
    // 只保留 6 个碳与 6 根环上的键，模拟画板上的 2D 苯（无显式氢）
    const lines = benzene2D.split('\n');
    const heavy = [
      'benzene', '  Ketcher', '',
      '  6  6  0  0  0  0  0  0  0  0999 V2000',
      ...lines.slice(4, 10),
      ...lines.slice(16, 22),
      'M  END',
    ].join('\n');
    await act(async () => {
      await fake.ketcher.setMolecule(heavy);
    });
    await waitFor(() => expect(within(panel('board')).getByTestId('viewer3d')).toHaveTextContent('atoms:12 generated'), {
      timeout: 8000,
    });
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
  beforeEach(() => {
    fake.reset();
    useAppStore.setState({ activeTab: 'qcl', handoff: null, injection: null, uploadDraft: null, qclDraft: null });
  });

  const loadSample = async (fileName: string) => {
    // QCL 标签的编辑器代码按需加载，首次可能稍慢
    const select = await screen.findByLabelText('载入示例程序', {}, { timeout: 8000 });
    fireEvent.change(select, { target: { value: fileName } });
    await waitFor(() => expect(panel('qcl').querySelector('.cm-content')?.textContent).toContain('qcl.Molecule'));
  };

  it('截图示例：解析出 N₂，键长参数 d 默认取 compile() 的 1.1，拖动滑块只改 3D', async () => {
    render(<MoleculeStudio />);
    expect(within(panel('qcl')).getByRole('button', { name: /在画板中编辑/ })).toBeDisabled();
    await loadSample('n2_point.py');
    const p = panel('qcl');
    await waitFor(() => expect(within(p).getByTestId('viewer3d')).toHaveTextContent('atoms:2 | lastZ:1.1'));
    expect(within(p).getByText('cc-pvdz')).toBeInTheDocument();
    expect(within(p).getByText(/默认值 1.1，取自 compile\(\) 的实参/)).toBeInTheDocument();
    await waitFor(() => expect(p.querySelector('.structure2d svg')).not.toBeNull());
    const svgBefore = p.querySelector('.structure2d')!.innerHTML;

    fireEvent.change(within(p).getByRole('slider'), { target: { value: '2' } });
    await waitFor(() => expect(within(p).getByTestId('viewer3d')).toHaveTextContent('lastZ:2'));
    expect(p.querySelector('.structure2d')!.innerHTML).toBe(svgBefore);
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
    const user = userEvent.setup();
    render(<MoleculeStudio />);
    await loadSample('reaction_energy.py');
    const p = panel('qcl');
    const select = await within(p).findByLabelText('选择分子');
    expect(within(select).getAllByRole('option')).toHaveLength(2);
    fireEvent.change(select, { target: { value: within(select).getAllByRole('option')[1].getAttribute('value') } });
    await waitFor(() => expect(within(p).getByText('1（多重度 2）')).toBeInTheDocument());
    await waitFor(() => expect(within(p).getByTestId('viewer3d')).toHaveTextContent('atoms:1'));

    fireEvent.change(select, { target: { value: within(select).getAllByRole('option')[0].getAttribute('value') } });
    const button = within(p).getByRole('button', { name: /在画板中编辑/ });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(screen.getByRole('tab', { name: /画板/ })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(fake.state.setMoleculeCalls).toHaveLength(1));
    await waitFor(() => expect(within(panel('board')).getByTestId('viewer3d')).toHaveTextContent('atoms:2 | lastZ:0.74'));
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
    const button = within(p).getByRole('button', { name: /在画板中编辑/ });
    await waitFor(() => expect(button).toBeEnabled());
    const svgBefore = p.querySelector('.structure2d')!.innerHTML;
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
    expect(p.querySelector('.structure2d')!.innerHTML).toBe(svgBefore);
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
    expect(p.querySelector('.structure2d svg')).toBeNull();
  });
});
