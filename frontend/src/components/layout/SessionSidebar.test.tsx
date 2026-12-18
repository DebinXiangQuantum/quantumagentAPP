/** SessionSidebar.test.tsx —— 左侧竖排导航行为（v1.28 会话列表已移到右侧 ConversationPanel）。 */
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SessionSidebar } from './SessionSidebar';
import { useUiStore } from '../../store/uiStore';
import { useAuthStore } from '../../store/authStore';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// 样式源文本：断言 v1.53 侧栏布局规则（vitest cwd = frontend/）
const layoutCss = readFileSync(join(process.cwd(), 'src/styles/layout.css'), 'utf-8');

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

  it('v1.75：点击侧栏产品名进入平台主页', () => {
    useUiStore.getState().resetForTest();
    render(<SessionSidebar />);
    fireEvent.click(screen.getByTestId('sidebar-workspace-home'));
    expect(useUiStore.getState().homeOpen).toBe(true);
  });

  it('v1.65：在其它页面（如设置）点「分子画板」也能进入（先关掉当前页）', () => {
    useUiStore.getState().resetForTest();
    window.location.hash = '';
    useUiStore.setState({ settingsOpen: true });
    render(<SessionSidebar />);
    fireEvent.click(screen.getByTestId('nav-studio'));
    expect(useUiStore.getState().settingsOpen).toBe(false);
    expect(window.location.hash).toBe('#/molecule-studio');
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

  it('「量子金融」= 首页（合并）；子卡片一直展开（v1.67）', () => {
    useUiStore.getState().resetForTest();
    render(<SessionSidebar />);
    // v1.67：不进入量子金融页也能看到全部子项（字面意义上的「一直展开」）
    expect(screen.getByTestId('finance-subnav')).toBeInTheDocument();
    expect(screen.getByTestId('nav-finance')).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByTestId('nav-finance'));
    expect(useUiStore.getState().financePageOpen).toBe(true);
    expect(useUiStore.getState().financePath).toBe('/home');
    expect(screen.getByTestId('nav-finance')).toHaveClass('sidebar-nav__item--active');
    expect(screen.queryByTestId('nav-finance-home')).toBeNull();
    // v1.43：没有独立的箭头按钮，箭头在「量子金融」按钮内部
    expect(screen.queryByTestId('nav-finance-toggle')).toBeNull();
    fireEvent.click(screen.getByTestId('nav-finance-quantumChips'));
    expect(useUiStore.getState().financePath).toBe('/quantum-chips');
    expect(screen.getByTestId('nav-finance-quantumChips')).toHaveClass(
      'sidebar-subnav__item--active',
    );
    // 在子页点「量子金融」→ 回首页（首页合并），子卡片仍展开
    fireEvent.click(screen.getByTestId('nav-finance'));
    expect(useUiStore.getState().financePath).toBe('/home');
    expect(screen.getByTestId('finance-subnav')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('nav-credits'));
    expect(useUiStore.getState().financePageOpen).toBe(false);
    expect(useUiStore.getState().financeSubnavOpen).toBe(false);
    // 子卡片仍然在（一直展开）
    expect(screen.getByTestId('finance-subnav')).toBeInTheDocument();
  });

  it('v1.67：未进入量子金融时直接点子项 → 进入量子金融对应子页', () => {
    useUiStore.getState().resetForTest();
    render(<SessionSidebar />);
    fireEvent.click(screen.getByTestId('nav-finance-quantumChips'));
    expect(useUiStore.getState().financePageOpen).toBe(true);
    expect(useUiStore.getState().financePath).toBe('/quantum-chips');
    expect(screen.getByTestId('nav-finance-quantumChips')).toHaveClass(
      'sidebar-subnav__item--active',
    );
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

describe('v1.53 侧栏：收纳按钮 / 底部设置用户 / 量子金融配色 / 条目内边距', () => {
  it('工作区行右侧是收纳按钮，点击后侧栏折叠', () => {
    useUiStore.getState().resetForTest();
    render(<SessionSidebar />);
    expect(screen.getByTestId('sidebar-collapse')).toBeInTheDocument();
    expect(document.querySelector('.sidebar-workspace__chevron')).toBeNull();
    fireEvent.click(screen.getByTestId('sidebar-collapse'));
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);
    // v1.55：再点一次（同一个图标）展开
    fireEvent.click(screen.getByTestId('sidebar-collapse'));
    expect(useUiStore.getState().sidebarCollapsed).toBe(false);
  });

  it('nav 撑满剩余高度（设置 / 用户行贴底），条目内边距加大', () => {
    expect(layoutCss).toMatch(/\.sidebar-nav \{[^}]*flex: 1 1 auto;/);
    expect(layoutCss).toMatch(/\.sidebar-nav__item \{[^}]*padding: 10px var\(--space-12\);/);
    expect(layoutCss).toMatch(/\.sidebar-workspace__avatar--btn \{/);
  });

  it('量子金融激活态用紫色，与其它蓝色激活项区分', () => {
    expect(layoutCss).toMatch(
      /\.sidebar-nav__item--submenu\.sidebar-nav__item--active \{[^}]*var\(--accent-violet\)/,
    );
  });
});

describe('v1.54 折叠态 = 56px 图标收边栏', () => {
  it('折叠列宽改为 rail 变量（不再为 0），隐藏文字、图标居中', () => {
    expect(layoutCss).toMatch(/--shell-sidebar-rail-width: 56px;/);
    expect(layoutCss).toMatch(
      /\.app-body--sidebar-collapsed \{\s*grid-template-columns: var\(--shell-sidebar-rail-width\) minmax\(0, 1fr\);/,
    );
    expect(layoutCss).toMatch(
      /\.session-sidebar\[data-collapsed='true'\] \.sidebar-nav__item \{\s*justify-content: center;/,
    );
    expect(layoutCss).toMatch(
      /\.session-sidebar\[data-collapsed='true'\] \.sidebar-nav__item > span\.truncate/,
    );
  });
});

describe('v1.55 收纳按钮 = 左侧工作区图标 + 平滑过渡', () => {
  it('收纳按钮就是 sidebar-workspace__avatar（button），不再是右侧单独按钮', () => {
    useUiStore.getState().resetForTest();
    render(<SessionSidebar />);
    const btn = screen.getByTestId('sidebar-collapse');
    expect(btn).toHaveClass('sidebar-workspace__avatar');
    expect(btn.tagName).toBe('BUTTON');
    expect(btn).toHaveAttribute('aria-expanded', 'true');
    expect(document.querySelector('.sidebar-workspace__collapse')).toBeNull();
  });

  it('.app-body 的 grid-template-columns 有过渡动画', () => {
    expect(layoutCss).toMatch(
      /\.app-body \{[^}]*transition: grid-template-columns var\(--motion-panel\) var\(--ease-out\);/,
    );
  });
});

describe('v1.56 左下角用户菜单（替代顶栏的用户/退出/租户号/连接灯）', () => {
  it('点击用户行弹出菜单：姓名 + 邮箱 + 邀请/主题/文档/获取帮助/退出登录', () => {
    useUiStore.getState().resetForTest();
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'u1', username: 'alice', email: 'alice@example.com', display_name: 'Alice' },
    });
    render(<SessionSidebar />);
    expect(screen.queryByTestId('sidebar-user-menu')).toBeNull();
    fireEvent.click(screen.getByTestId('sidebar-user'));
    const menu = screen.getByTestId('sidebar-user-menu');
    expect(menu.textContent).toContain('Alice');
    expect(menu.textContent).toContain('alice@example.com');
    expect(menu.textContent).toContain('邀请');
    expect(menu.textContent).toContain('文档');
    expect(menu.textContent).toContain('获取帮助');
    expect(screen.getByTestId('usermenu-logout')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('usermenu-theme'));
    fireEvent.click(screen.getByTestId('usermenu-theme-dark'));
    expect(useUiStore.getState().theme).toBe('dark');
    // 再点用户行收起
    fireEvent.click(screen.getByTestId('sidebar-user'));
    expect(screen.queryByTestId('sidebar-user-menu')).toBeNull();
    useAuthStore.setState({ user: null, status: 'anonymous' });
  });
});
