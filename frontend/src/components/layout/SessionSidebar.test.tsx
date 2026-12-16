/** SessionSidebar.test.tsx —— 左侧竖排导航行为（v1.28 会话列表已移到右侧 ConversationPanel）。 */
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SessionSidebar } from './SessionSidebar';
import { useUiStore } from '../../store/uiStore';

describe('SessionSidebar 左侧竖排导航', () => {
  it('工作区 + 导航（轨迹 / 积分 / 设置）', () => {
    useUiStore.getState().resetForTest();
    render(<SessionSidebar />);
    expect(screen.getByTestId('sidebar-workspace')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('nav-trajectories'));
    expect(useUiStore.getState().trajectoriesOpen).toBe(true);
    fireEvent.click(screen.getByTestId('nav-overview'));
    expect(useUiStore.getState().trajectoriesOpen).toBe(false);
    fireEvent.click(screen.getByTestId('nav-credits'));
    expect(useUiStore.getState().creditsOpen).toBe(true);
    fireEvent.click(screen.getByTestId('open-settings'));
    expect(useUiStore.getState().settingsOpen).toBe(true);
  });

  it('左侧导航含「硬件拓扑」「任务 DAG」，点击进入对应页面并高亮', () => {
    useUiStore.getState().resetForTest();
    render(<SessionSidebar />);
    fireEvent.click(screen.getByTestId('nav-hardware'));
    expect(useUiStore.getState().inspectorPageOpen).toBe(true);
    expect(useUiStore.getState().inspectorTab).toBe('hardware');
    expect(screen.getByTestId('nav-hardware')).toHaveClass('sidebar-nav__item--active');
    fireEvent.click(screen.getByTestId('nav-dag'));
    expect(useUiStore.getState().inspectorTab).toBe('dag');
    expect(screen.getByTestId('nav-dag')).toHaveClass('sidebar-nav__item--active');
    expect(screen.getByTestId('nav-hardware')).not.toHaveClass('sidebar-nav__item--active');
    fireEvent.click(screen.getByTestId('nav-overview'));
    expect(useUiStore.getState().inspectorPageOpen).toBe(false);
  });

  it('「量子金融」= 首页（合并）；点右侧下拉小箭头才展开子卡片', () => {
    useUiStore.getState().resetForTest();
    render(<SessionSidebar />);
    expect(screen.queryByTestId('finance-subnav')).toBeNull();
    fireEvent.click(screen.getByTestId('nav-finance'));
    expect(useUiStore.getState().financePageOpen).toBe(true);
    expect(useUiStore.getState().financePath).toBe('/home');
    expect(screen.getByTestId('nav-finance')).toHaveClass('sidebar-nav__item--active');
    // v1.39：默认收起子卡片；「首页」已并入「量子金融」，不再有独立的首页子项
    expect(screen.queryByTestId('finance-subnav')).toBeNull();
    expect(screen.queryByTestId('nav-finance-home')).toBeNull();
    fireEvent.click(screen.getByTestId('nav-finance-toggle'));
    expect(screen.getByTestId('finance-subnav')).toBeInTheDocument();
    expect(screen.getByTestId('nav-finance-toggle')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByTestId('nav-finance-home')).toBeNull();
    fireEvent.click(screen.getByTestId('nav-finance-quantumChips'));
    expect(useUiStore.getState().financePath).toBe('/quantum-chips');
    expect(screen.getByTestId('nav-finance-quantumChips')).toHaveClass(
      'sidebar-subnav__item--active',
    );
    fireEvent.click(screen.getByTestId('nav-finance-toggle'));
    expect(screen.queryByTestId('finance-subnav')).toBeNull();
    fireEvent.click(screen.getByTestId('nav-credits'));
    expect(useUiStore.getState().financePageOpen).toBe(false);
    expect(useUiStore.getState().financeSubnavOpen).toBe(false);
    expect(screen.queryByTestId('finance-subnav')).toBeNull();
  });

  it('未在金融页时点下拉箭头：进入金融页并展开子卡片', () => {
    useUiStore.getState().resetForTest();
    render(<SessionSidebar />);
    fireEvent.click(screen.getByTestId('nav-finance-toggle'));
    expect(useUiStore.getState().financePageOpen).toBe(true);
    expect(useUiStore.getState().financeSubnavOpen).toBe(true);
    expect(screen.getByTestId('finance-subnav')).toBeInTheDocument();
  });

  it('分子画板页也保留侧栏：点击其它导航会清除画板地址', () => {
    useUiStore.getState().resetForTest();
    useUiStore.setState({ studioOpen: true });
    window.location.hash = '#/molecule-studio';
    render(<SessionSidebar />);
    expect(screen.getByTestId('nav-studio')).toHaveClass('sidebar-nav__item--active');
    fireEvent.click(screen.getByTestId('nav-credits'));
    expect(useUiStore.getState().creditsOpen).toBe(true);
    expect(useUiStore.getState().studioOpen).toBe(false);
    expect(window.location.hash).toBe('');
  });
});
