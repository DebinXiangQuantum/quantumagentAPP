/**
 * AppShell.test.tsx —— 常驻左侧导航 + 主区页面切换（v1.24）。
 *
 * 覆盖：
 *  1. 顶栏产品名 + 常驻侧栏 + 默认对话主区；
 *  2. 左侧导航进入「硬件拓扑」「任务 DAG」页，页内标题/tablist 已删；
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
    // v1.63：产品名只在左侧工作区名显示（顶栏不再重复）
    expect(
      screen.getByText('QuantumAgent · 异构量子智能体平台'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('session-sidebar')).toBeInTheDocument();
    expect(screen.getByTestId('chat-panel')).toBeInTheDocument();
    // v1.24：右侧检查器已改为左侧导航进入的独立页面
    expect(screen.queryByTestId('inspector-panel')).toBeNull();
  });

  it('左侧导航进入「硬件拓扑 / 任务 DAG」页，页内标题和 Tab 已删', () => {
    render(<AppShell />);
    fireEvent.click(screen.getByTestId('nav-hardware'));
    expect(screen.getByTestId('inspector-page')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '硬件拓扑' })).toBeNull();
    expect(screen.queryByTestId('chat-panel')).toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();

    fireEvent.click(screen.getByTestId('nav-dag'));
    expect(screen.queryByRole('heading', { name: '任务 DAG' })).toBeNull();
    expect(useUiStore.getState().inspectorTab).toBe('dag');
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

  it('v1.78：左侧导航「使用日志」进入独立页面', async () => {
    render(<AppShell />);
    fireEvent.click(screen.getByTestId('nav-usage-log'));
    expect(screen.getByTestId('usage-log-page')).toBeInTheDocument();
    expect(screen.getByTestId('topbar-title').textContent).toBe('使用日志');
    expect(screen.queryByTestId('chat-panel')).toBeNull();
  });

  it('v1.75：点击侧栏产品名进入主页，主页卡片可进入对应页面', () => {
    render(<AppShell />);
    fireEvent.click(screen.getByTestId('sidebar-workspace-home'));
    expect(screen.getByTestId('home-page')).toBeInTheDocument();
    // v1.79：顶栏不再重复显示「主页」，欢迎语本身就是主标题
    expect(screen.queryByTestId('topbar-title')).toBeNull();
    expect(screen.queryByTestId('chat-panel')).toBeNull();

    fireEvent.click(screen.getByTestId('home-card-credits'));
    expect(screen.getByTestId('credits-page')).toBeInTheDocument();
    expect(useUiStore.getState().homeOpen).toBe(false);

    // 其它页面点产品名也能回到主页
    fireEvent.click(screen.getByTestId('sidebar-workspace-home'));
    expect(screen.getByTestId('home-page')).toBeInTheDocument();
  });

  it('v1.65：侧栏通过工作区图标（sidebar-collapse）折叠/展开，顶栏不再有折叠按钮', () => {
    render(<AppShell />);
    const sidebar = screen.getByTestId('session-sidebar');
    expect(sidebar).toHaveAttribute('data-collapsed', 'false');
    expect(screen.queryByTestId('toggle-sidebar')).toBeNull();
    fireEvent.click(screen.getByTestId('sidebar-collapse'));
    expect(sidebar).toHaveAttribute('data-collapsed', 'true');
    fireEvent.click(screen.getByTestId('sidebar-collapse'));
    expect(sidebar).toHaveAttribute('data-collapsed', 'false');
  });
});
