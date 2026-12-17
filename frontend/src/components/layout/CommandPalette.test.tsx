/**
 * CommandPalette.test.tsx —— v1.61 全局搜索命令面板。
 *
 * 覆盖：页面条目列表、输入过滤、空态、Enter 执行并关闭、Esc/遮罩关闭、open=false 不渲染。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CommandPalette } from './CommandPalette';
import { useUiStore } from '../../store/uiStore';
import { useAppStore } from '../../store/appStore';

describe('CommandPalette 全局命令面板（v1.61）', () => {
  beforeEach(() => {
    useUiStore.getState().resetForTest();
    useAppStore.getState().resetForTest();
  });

  it('列出页面条目；输入「设置」过滤后只剩匹配项', () => {
    render(<CommandPalette open onClose={() => {}} />);
    expect(screen.getByTestId('command-palette')).toBeInTheDocument();
    expect(screen.getByTestId('cmd-item-page-settings')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('cmd-search-input'), { target: { value: '设置' } });
    expect(screen.getByTestId('cmd-item-page-settings')).toBeInTheDocument();
    expect(screen.queryByTestId('cmd-item-page-credits')).toBeNull();
  });

  it('无匹配 → 空态提示', () => {
    render(<CommandPalette open onClose={() => {}} />);
    fireEvent.change(screen.getByTestId('cmd-search-input'), { target: { value: 'zzzz' } });
    expect(screen.getByText('没有匹配项')).toBeInTheDocument();
  });

  it('Enter 执行当前项（跳设置页）并关闭面板', () => {
    const onClose = vi.fn();
    render(<CommandPalette open onClose={onClose} />);
    const input = screen.getByTestId('cmd-search-input');
    fireEvent.change(input, { target: { value: '设置' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(useUiStore.getState().settingsOpen).toBe(true);
    expect(onClose).toHaveBeenCalled();
  });

  it('Esc 关闭；点遮罩关闭', () => {
    const onClose = vi.fn();
    render(<CommandPalette open onClose={onClose} />);
    fireEvent.keyDown(screen.getByTestId('cmd-search-input'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(screen.getByTestId('command-palette'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('open=false 不渲染', () => {
    const { container } = render(<CommandPalette open={false} onClose={() => {}} />);
    expect(container.firstChild).toBeNull();
  });
});
