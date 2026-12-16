/**
 * AppShell.test.tsx —— 常驻左侧导航 + 主区页面切换（v1.24）。
 *
 * 覆盖：
 *  1. 顶栏产品名 + 常驻侧栏 + 默认对话主区；
 *  2. 左侧导航进入「硬件拓扑」「任务 DAG」页，两个 tab 可切换；
 *  3. 侧栏在所有页面常驻，点击导航即切换主区；
 *  4. 侧栏可通过顶栏按钮折叠/展开。
 *
 * 说明：交互用 fireEvent（白名单内 @testing-library/react 自带），
 * 不引入 @testing-library/user-event。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { AppShell } from './AppShell';
import { useUiStore } from '../../store/uiStore';

describe('AppShell 常驻侧栏 + 主区页面切换', () => {
  beforeEach(() => {
    useUiStore.getState().resetForTest();
  });

  it('渲染顶栏产品名、常驻侧栏与对话主区', () => {
    render(<AppShell />);
    expect(
      screen.getByText('QuantumAgent · 异构量子智能体平台'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('session-sidebar')).toBeInTheDocument();
    expect(screen.getByTestId('chat-panel')).toBeInTheDocument();
    // v1.24：右侧检查器已改为左侧导航进入的独立页面
    expect(screen.queryByTestId('inspector-panel')).toBeNull();
  });

  it('左侧导航进入「硬件拓扑 / 任务 DAG」页，页内两个 Tab 可切换', () => {
    render(<AppShell />);
    fireEvent.click(screen.getByTestId('nav-hardware'));
    expect(screen.getByTestId('inspector-page')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '硬件拓扑' })).toBeInTheDocument();
    expect(screen.queryByTestId('chat-panel')).toBeNull();

    fireEvent.click(screen.getByTestId('nav-dag'));
    expect(screen.getByRole('heading', { name: '任务 DAG' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: '硬件拓扑' }));
    expect(useUiStore.getState().inspectorTab).toBe('hardware');
  });

  it('左侧导航「量子金融」进入金融页', async () => {
    render(<AppShell />);
    fireEvent.click(screen.getByTestId('nav-finance'));
    expect(screen.getByTestId('finance-page')).toBeInTheDocument();
    // v1.30：先同步量子金融会话再挂 iframe
    expect(await screen.findByTestId('finance-frame')).toBeInTheDocument();
  });

  it('点击左侧导航切换主区，侧栏始终常驻', () => {
    render(<AppShell />);
    fireEvent.click(screen.getByTestId('nav-credits'));
    expect(screen.getByTestId('session-sidebar')).toBeInTheDocument();
    expect(useUiStore.getState().creditsOpen).toBe(true);
    expect(screen.getByTestId('session-sidebar')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('nav-overview'));
    expect(screen.getByTestId('session-sidebar')).toBeInTheDocument();
    expect(screen.getByTestId('chat-panel')).toBeInTheDocument();
  });

  it('侧栏可通过顶栏按钮折叠/展开', () => {
    render(<AppShell />);
    const sidebar = screen.getByTestId('session-sidebar');
    expect(sidebar).toHaveAttribute('data-collapsed', 'false');
    fireEvent.click(screen.getByTestId('toggle-sidebar'));
    expect(sidebar).toHaveAttribute('data-collapsed', 'true');
    fireEvent.click(screen.getByTestId('toggle-sidebar'));
    expect(sidebar).toHaveAttribute('data-collapsed', 'false');
  });
});
