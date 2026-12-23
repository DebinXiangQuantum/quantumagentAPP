/** MoleculeArtifactBody：对话内分子结果卡片（3D 渲染 + 能量 + 查看详细报告按钮）。 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MoleculeArtifactBody } from './MoleculeArtifactBody';
import { useAppStore as useStudioStore } from '../molecule-studio/store/appStore';
import { useUiStore } from '../../store/uiStore';

vi.mock('../molecule-studio/components/viewer/Molecule3DViewer', () => ({
  Molecule3DViewer: ({ label }: { label: string }) => (
    <div data-testid="mock-3d-viewer">{label}</div>
  ),
}));

vi.mock('../molecule-studio/components/viewer/Protein3DViewer', () => ({
  Protein3DViewer: ({ label }: { label: string }) => (
    <div data-testid="mock-protein-viewer">{label}</div>
  ),
}));

const H2_XYZ = '2\nH2\nH 0 0 0\nH 0 0 0.74';

describe('MoleculeArtifactBody', () => {
  it('渲染 3D 预览、分子式与能量；点击按钮进入分子画板', () => {
    useStudioStore.getState().clearInjection();
    render(
      <MoleculeArtifactBody
        payload={{
          format: 'xyz',
          content: H2_XYZ,
          label: 'H₂',
          energy_hartree: -1.1372,
        }}
      />,
    );
    expect(screen.getByTestId('mock-3d-viewer')).toBeInTheDocument();
    expect(screen.getByTestId('molecule-card').textContent).toContain('H2');
    expect(screen.getByTestId('molecule-card-energy').textContent).toContain('-1.1372');

    fireEvent.click(screen.getByTestId('molecule-card-report'));
    expect(window.location.hash).toBe('#/molecule-studio');
    expect(useStudioStore.getState().injection?.content).toBe(H2_XYZ);
    useStudioStore.getState().clearInjection();
    window.location.hash = '';
  });

  it('没有能量时显示占位；解析失败降级为代码预览但不崩溃', () => {
    render(
      <MoleculeArtifactBody
        payload={{ format: 'qcl', content: "m = qcl.Molecule('H 0 0 0', 'sto-3g')" }}
      />,
    );
    expect(screen.getByTestId('molecule-card-energy').textContent).toContain('—');
    expect(screen.getByTestId('molecule-card-report')).toBeInTheDocument();
  });
});

describe('MoleculeArtifactBody run_id', () => {
  it('有 run_id 也不再显示「查看轨迹」按钮', () => {
    render(
      <MoleculeArtifactBody payload={{ format: 'xyz', content: H2_XYZ, label: 'H₂', run_id: 'h2_n2e2' }} />,
    );
    expect(screen.queryByTestId('molecule-card-trajectory')).toBeNull();
  });
});

describe('MoleculeArtifactBody protein card', () => {
  it('蛋白质卡片：3D 卡通渲染 + 残基/链/原子数/PDB，不显示画板报告按钮', () => {
    render(
      <MoleculeArtifactBody
        payload={{
          format: 'pdb',
          content: 'ATOM      1  N   ALA A   1       0.000   0.000   0.000\n',
          label: '泛素（PDB 1UBQ）',
          protein: {
            pdb_id: '1UBQ',
            name: '泛素',
            atoms: 602,
            residues: 76,
            chains: ['A'],
          },
        }}
      />,
    );
    const card = screen.getByTestId('molecule-card');
    expect(card.getAttribute('data-kind')).toBe('protein');
    expect(screen.getByTestId('mock-protein-viewer')).toBeInTheDocument();
    expect(card.textContent).toContain('76');
    expect(card.textContent).toContain('1UBQ');
    expect(screen.queryByTestId('molecule-card-report')).toBeNull();
  });
});

describe('MoleculeArtifactBody Agent XYZ 与报告跳转', () => {
  it('缺少首行原子数的 XYZ 也能渲染 3D 与分子式，不显示原始坐标文本', () => {
    render(
      <MoleculeArtifactBody
        payload={{
          format: 'xyz',
          content: 'CO2\nC 0.0 0.0 0.0\nO -1.16 0.0 0.0\nO 1.16 0.0 0.0\n',
          label: 'CO2 RHF/STO-3G E=-185.064696 Ha',
          energy_hartree: -185.06469568222178,
        }}
      />,
    );
    expect(screen.getByTestId('mock-3d-viewer')).toBeInTheDocument();
    expect(screen.queryByTestId('molecule-card-placeholder')).toBeNull();
    const card = screen.getByTestId('molecule-card');
    expect(card.textContent).toContain('CO2');
    expect(card.textContent).toContain('3 个原子');
    expect(card.textContent).not.toContain('C 0.0 0.0 0.0');
  });

  it('带会话上下文时点击按钮跳转计算报告页', () => {
    window.location.hash = '';
    render(
      <MoleculeArtifactBody
        payload={{ format: 'xyz', content: H2_XYZ, label: 'H₂', energy_hartree: -1.1372 }}
        context={{ conversationId: 'c-32', messageId: 'm-242', artifactId: 'a-103' }}
      />,
    );
    fireEvent.click(screen.getByTestId('molecule-card-report'));
    expect(useUiStore.getState().reportsOpen).toBe(true);
    expect(useUiStore.getState().trajectoriesOpen).toBe(false);
    expect(useUiStore.getState().focusReport).toEqual({
      conversationId: 'c-32',
      artifactId: 'a-103',
      messageId: 'm-242',
    });
    useUiStore.getState().resetForTest();
  });
});
