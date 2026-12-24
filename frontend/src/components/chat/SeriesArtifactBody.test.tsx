/** SeriesArtifactBody：数值表进卡片、扫描点渲染曲线，不展示原始数据。 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useUiStore } from '../../store/uiStore';
import { SeriesArtifactBody } from './SeriesArtifactBody';

vi.mock('../molecule-studio/components/viewer/Molecule3DViewer', () => ({
  Molecule3DViewer: ({ label }: { label: string }) => <div data-testid="mock-3d-viewer">{label}</div>,
}));

const CO2_SERIES = {
  title: 'CO2 RHF/STO-3G',
  xLabel: 'system',
  yLabel: 'Ha',
  points: [
    { label: 'total energy', x: 1, y: -185.06469568222178, xyz: '3\nCO2\nC 0.0 0.0 0.0\nO -1.16 0.0 0.0\nO 1.16 0.0 0.0\n' },
    { label: 'HOMO', x: 2, y: -0.3939789829572127 },
    { label: 'LUMO', x: 3, y: 0.3297777498933481 },
  ],
};

describe('SeriesArtifactBody', () => {
  it('多标签指标渲染为结构化结果表，无原始数据入口', () => {
    render(<SeriesArtifactBody payload={CO2_SERIES} />);
    const card = screen.getByTestId('series-card');
    expect(card.getAttribute('data-mode')).toBe('metrics');
    expect(screen.queryByText('原始数据（未注册的渲染器）')).toBeNull();
    expect(screen.queryByText('查看原始数据')).toBeNull();
    expect(screen.getByTestId('series-results-table')).toBeInTheDocument();
    expect(screen.getByText('总能量')).toBeInTheDocument();
    expect(screen.getByText('-185.064696 Ha')).toBeInTheDocument();
    expect(screen.getByText('HOMO')).toBeInTheDocument();
    expect(screen.getByText('LUMO')).toBeInTheDocument();
  });

  it('支持 eV 单位的能隙指标行，不误标 Ha', () => {
    render(
      <SeriesArtifactBody
        payload={{
          ...CO2_SERIES,
          points: [...CO2_SERIES.points, { label: 'gap', x: 4, y: 22.515722, unit: 'eV' }],
        }}
      />,
    );
    expect(screen.getByText('HOMO–LUMO 能隙')).toBeInTheDocument();
    expect(screen.getByText('22.515722 eV')).toBeInTheDocument();
  });

  it('带会话上下文时显示「查看计算报告」按钮并跳转到报告页', () => {
    useUiStore.getState().resetForTest();
    render(
      <SeriesArtifactBody
        payload={CO2_SERIES}
        context={{ conversationId: 'c-32', messageId: 'm-242', artifactId: 'a-102' }}
      />,
    );
    fireEvent.click(screen.getByTestId('series-card-report'));
    expect(useUiStore.getState().reportsOpen).toBe(true);
    expect(useUiStore.getState().focusReport).toEqual({
      conversationId: 'c-32',
      artifactId: 'a-102',
      messageId: 'm-242',
    });
    useUiStore.getState().resetForTest();
  });

  it('连续扫描点渲染 SVG 曲线而不是原始 JSON', () => {
    render(
      <SeriesArtifactBody
        payload={{
          title: 'N₂ 键长扫描',
          xLabel: '键长 (Å)',
          yLabel: '能量 (Ha)',
          points: [
            { x: 0.9, y: -108.5 },
            { x: 1.1, y: -109.1 },
            { x: 1.3, y: -108.9 },
          ],
        }}
      />,
    );
    expect(screen.getByTestId('series-card').getAttribute('data-mode')).toBe('curve');
    expect(screen.getByRole('img', { name: /N₂ 键长扫描/ })).toBeInTheDocument();
    expect(screen.queryByText('查看原始数据')).toBeNull();
  });
});
