/** 结果区契约：真实序列解析、显式交互、错误呈现及安全输出。 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResultsPanel, parseSeries, type StudioResult } from './ResultsPanel';

afterEach(cleanup);
const series = {
  title: '势能扫描',
  xLabel: '键长 / Å',
  yLabel: '能量 / Ha',
  points: [
    { x: 1, y: -2, xyz: '1\nH\nH 0 0 0', label: '构型一' },
    { x: 2, y: -1 },
  ],
};
const result: StudioResult = {
  status: 'ok',
  stdout: `QAP_SERIES ${JSON.stringify(series)}`,
  stderr: '',
  elapsed_s: 1.2,
};

describe('ResultsPanel', () => {
  it('preserves all valid series and point order without inventing values', () => {
    expect(
      parseSeries(`${result.stdout}\r\nQAP_SERIES ${JSON.stringify({ ...series, title: '第二组' })}`).series,
    ).toEqual([series, { ...series, title: '第二组' }]);
  });
  it('rejects malformed, empty and nonfinite series without silently dropping points', () => {
    const input = [
      'QAP_SERIES broken',
      'QAP_SERIES {}',
      `QAP_SERIES ${JSON.stringify({ ...series, points: [] })}`,
      `QAP_SERIES {"title":"bad","xLabel":"x","yLabel":"y","points":[{"x":1e999,"y":2}]}`,
    ].join('\n');
    expect(parseSeries(input)).toEqual({ series: [], rejected: 4 });
  });
  it('requires user interaction to select coordinates and link a structure', () => {
    const onPoint = vi.fn();
    render(<ResultsPanel result={result} stale={false} onPoint={onPoint} />);
    expect(onPoint).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '选择数据点 1：构型一' }));
    expect(onPoint).toHaveBeenCalledWith(series.points[0]);
    expect(screen.getByText('已选择：构型一')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '表格' }));
    expect(screen.getByRole('table')).toHaveTextContent('键长 / Å');
    fireEvent.click(screen.getByRole('button', { name: '选择第 2 行' }));
    expect(onPoint).toHaveBeenLastCalledWith(series.points[1]);
  });

  it('keeps labels inside the axes while retaining full precision in the table', () => {
    const y = -108.456724183;
    const sample = {
      ...series,
      points: [
        { x: 0, y },
        { x: 1, y: 1e-20 },
      ],
    };
    const { container } = render(
      <ResultsPanel
        result={{ ...result, stdout: 'QAP_SERIES ' + JSON.stringify(sample) }}
        stale={false}
        onPoint={vi.fn()}
      />,
    );
    const ticks = Array.from(container.querySelectorAll('svg text:not(.results-axis-label)'));
    expect(ticks.length).toBeGreaterThan(1);
    expect(ticks.every((el) => (el.textContent ?? '').length <= 9)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '表格' }));
    expect(screen.getByRole('table')).toHaveTextContent(String(y));
  });
  it('shows waiting, stale and failure states with optional actions', () => {
    const onFix = vi.fn();
    const onCollapse = vi.fn();
    const { rerender } = render(<ResultsPanel result={null} stale={false} onPoint={vi.fn()} />);
    expect(screen.getByText('运行计算后，结果将显示在这里。')).toBeInTheDocument();
    rerender(
      <ResultsPanel
        result={{ ...result, status: 'failed', stderr: 'ValueError: bad input' }}
        stale
        onPoint={vi.fn()}
        onFix={onFix}
        onCollapse={onCollapse}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('计算失败');
    expect(screen.getByText(/输入已更改/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '检查并修复' }));
    expect(onFix).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '收起计算结果' }));
    expect(onCollapse).toHaveBeenCalledOnce();
  });
  it('renders only inline PNG data and treats logs as text', () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZYsAAAAASUVORK5CYII=';
    const { container } = render(
      <ResultsPanel
        result={{
          ...result,
          stdout: '<img src=x onerror=alert(1)>',
          images: [
            { name: '能量图', data: png },
            { name: '不安全', data: 'https://evil.test/a.png' },
          ],
        }}
        stale={false}
        onPoint={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '图片（1）' }));
    expect(screen.getByRole('img', { name: '能量图' })).toHaveAttribute('src', `data:image/png;base64,${png}`);
    expect(container.querySelectorAll('img')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '原始日志' }));
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(container.querySelectorAll('img')).toHaveLength(0);
  });
  it('does not carry a selected point into a different result', () => {
    const { rerender } = render(<ResultsPanel result={result} stale={false} onPoint={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '选择数据点 1：构型一' }));
    rerender(
      <ResultsPanel result={{ ...result, stdout: result.stdout + '\nfinished' }} stale={false} onPoint={vi.fn()} />,
    );
    expect(screen.queryByText('已选择：构型一')).not.toBeInTheDocument();
  });
  it('switches groups without emitting a point and supports keyboard selection', () => {
    const onPoint = vi.fn();
    render(
      <ResultsPanel
        result={{
          ...result,
          stdout: `${result.stdout}\nQAP_SERIES ${JSON.stringify({ ...series, title: '第二组', points: [{ x: 9, y: 8 }] })}`,
        }}
        stale={false}
        onPoint={onPoint}
      />,
    );
    fireEvent.change(screen.getByRole('combobox', { name: '选择数据组' }), { target: { value: '1' } });
    expect(onPoint).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('button', { name: '选择数据点 1：点 1' }), { key: 'Enter' });
    expect(onPoint).toHaveBeenCalledWith({ x: 9, y: 8 });
    expect(screen.getByText('此点未返回结构坐标')).toBeInTheDocument();
  });
  it('keeps SVG coordinates finite for constant and very large finite values', () => {
    const { container } = render(
      <ResultsPanel
        result={{
          ...result,
          stdout: `QAP_SERIES ${JSON.stringify({
            ...series,
            points: [
              { x: -1e308, y: 7 },
              { x: 1e308, y: 7 },
            ],
          })}`,
        }}
        stale={false}
        onPoint={vi.fn()}
      />,
    );
    expect(container.querySelector('polyline')?.getAttribute('points')).not.toMatch(/NaN|Infinity/);
    // 两个极值应落在轴的两端，常量 y 序列沿中心水平线排列。
    const points = container.querySelector('polyline')!.getAttribute('points')!.split(' ');
    expect(points).toEqual(['86,99', '536,99']);
  });
  it.each(['running', 'cancelled', 'timeout'] as const)('communicates %s without fabricating data', (status) => {
    render(<ResultsPanel result={{ status, stdout: '', stderr: '' }} stale={false} onPoint={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /选择数据点/ })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      status === 'running' ? '正在计算' : status === 'cancelled' ? '计算已取消' : '计算超时',
    );
  });
});
