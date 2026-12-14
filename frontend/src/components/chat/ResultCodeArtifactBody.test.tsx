/** ResultArtifactBody / CodeArtifactBody：计算结果卡片 & 代码卡片。 */
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ResultArtifactBody } from './ResultArtifactBody';
import { CodeArtifactBody } from './CodeArtifactBody';
import { useAppStore as useStudioStore } from '../molecule-studio/store/appStore';
import { useUiStore } from '../../store/uiStore';

const RESULT = {
  label: 'H₂O 计算结果',
  kind: 'chemflow',
  status: 'ok',
  energy_hartree: -75.012345,
  metrics: [
    { label: 'VQE 能量', value: '-75.012345', unit: 'Ha' },
    { label: '基组', value: 'sto-3g', unit: '' },
  ],
  notes: ['决策：stop'],
  lines: ['ENERGY_HARTREE= -75.012345'],
  run_id: 'h2o_n3e2',
};

describe('ResultArtifactBody', () => {
  it('渲染能量 + 指标行 + 备注 + 输出摘要；点击轨迹按钮打开轨迹页', () => {
    useUiStore.setState({ trajectoriesOpen: false, focusRunId: null });
    render(<ResultArtifactBody payload={RESULT} />);
    expect(screen.getByTestId('result-card-energy').textContent).toContain('-75.012345');
    expect(screen.getByTestId('result-card').textContent).toContain('VQE 能量');
    expect(screen.getByTestId('result-card').textContent).toContain('决策：stop');
    expect(screen.getByTestId('result-card-lines').textContent).toContain('ENERGY_HARTREE');
    fireEvent.click(screen.getByTestId('result-card-trajectory'));
    expect(useUiStore.getState().trajectoriesOpen).toBe(true);
    expect(useUiStore.getState().focusRunId).toBe('h2o_n3e2');
    useUiStore.setState({ trajectoriesOpen: false, focusRunId: null });
  });

  it('畸形载荷不崩溃', () => {
    render(<ResultArtifactBody payload={null} />);
    expect(screen.getByTestId('result-card')).toBeInTheDocument();
  });
});

describe('CodeArtifactBody', () => {
  it('渲染代码；QCL 代码可一键在分子画板打开', () => {
    useStudioStore.getState().clearInjection();
    render(
      <CodeArtifactBody
        payload={{ language: 'qcl', code: "m = qcl.Molecule('H 0 0 0', 'sto-3g')", label: 'QCL 代码' }}
      />,
    );
    expect(screen.getByTestId('code-card-code').textContent).toContain('qcl.Molecule');
    expect(screen.getByTestId('code-card-lang').textContent).toBe('qcl');
    fireEvent.click(screen.getByTestId('code-card-open'));
    expect(window.location.hash).toBe('#/molecule-studio');
    expect(useStudioStore.getState().injection?.format).toBe('qcl');
    expect(useStudioStore.getState().injection?.content).toContain('qcl.Molecule');
    useStudioStore.getState().clearInjection();
    window.location.hash = '';
  });

  it('python 复现脚本：没有「在分子画板打开」按钮', () => {
    render(<CodeArtifactBody payload={{ language: 'python', code: 'from pyscf import gto' }} />);
    expect(screen.getByTestId('code-card-code').textContent).toContain('pyscf');
    expect(screen.queryByTestId('code-card-open')).toBeNull();
  });
});
