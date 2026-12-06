/**
 * AppShell.tsx —— 应用外壳：56px 顶栏 + 三栏主体（design.md §5，v1.1 设置页）。
 *
 * 职责：
 *  - 组合 TopBar / SessionSidebar / ChatPanel / InspectorPanel；
 *  - 以 CSS Grid 实现 264px · 流体(max 820px 对话列) · 360px 三栏；
 *  - v1.1 设置页：uiStore.settingsOpen 时以 SettingsPage 覆盖侧栏+对话区
 *    两列（跨 1/3 列），检查器保留在右列；
 *  - 响应式：<1280px 检查器浮层化，<960px 侧栏抽屉化（见 layout.css）。
 *
 * Props 契约：无 props（全部状态来自全局 store / 子组件自取）。
 * 交互行为：折叠按钮在 TopBar；data-collapsed 供测试与 CSS 断言。
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import { TopBar } from './TopBar';
import { SessionSidebar } from './SessionSidebar';
import { ChatPanel } from '../chat/ChatPanel';
import { InspectorPanel } from './InspectorPanel';
import { GlobalErrorBar } from '../common/GlobalErrorBar';
import { SettingsPage } from '../settings/SettingsPage';
import { CreditsPage } from '../settings/CreditsPage';
import { TrajectoryPage } from '../chemflow/TrajectoryPage';
import { useUiStore } from '../../store/uiStore';
import { useAppStore } from '../../store/appStore';
import { useTranslate } from '../../i18n';

const STUDIO_HASH = '#/molecule-studio';
const MoleculeStudio = lazy(() => import('../molecule-studio/MoleculeStudio'));

export function AppShell(): JSX.Element {
  const t = useTranslate();
  const [studioOpen, setStudioOpen] = useState(() => window.location.hash === STUDIO_HASH);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const inspectorOpen = useUiStore((s) => s.inspectorOpen);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const creditsOpen = useUiStore((s) => s.creditsOpen);
  const trajectoriesOpen = useUiStore((s) => s.trajectoriesOpen);
  const openTrajectories = useUiStore((s) => s.openTrajectories);
  const closeTrajectories = useUiStore((s) => s.closeTrajectories);
  const focusRunId = useUiStore((s) => s.focusRunId);
  const trajSidebarOpen = useUiStore((s) => s.trajSidebarOpen);
  const toggleTrajSidebar = useUiStore((s) => s.toggleTrajSidebar);
  const bootError = useAppStore((s) => s.bootError);
  const retryBootstrap = useAppStore((s) => s.retryBootstrap);

  // 画板只从精确的 hash 进入。离开轨迹时先清除旧状态，防止返回首页时写回旧 run。
  useEffect(() => {
    const parse = () => {
      if (typeof window === 'undefined') return;
      const studio = window.location.hash === STUDIO_HASH;
      setStudioOpen(studio);
      if (studio) {
        closeTrajectories();
        return;
      }
      const m = window.location.hash.match(/^#\/trajectories(?:\?run=([^&]+))?/);
      if (m) openTrajectories(m[1] ? decodeURIComponent(m[1]) : undefined);
    };
    parse();
    window.addEventListener('hashchange', parse);
    return () => window.removeEventListener('hashchange', parse);
  }, [openTrajectories, closeTrajectories]);

  // 地址栏与轨迹页状态同步：打开写 hash（可分享/刷新保留），关闭清除 hash
  // （避免关闭后刷新又被深链拽回轨迹页、看不到对话）。
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const hash = window.location.hash;
    if (hash === STUDIO_HASH) return;
    const isTraj = hash.startsWith('#/trajectories');
    if (trajectoriesOpen) {
      const desired = focusRunId
        ? `#/trajectories?run=${encodeURIComponent(focusRunId)}`
        : '#/trajectories';
      if (hash !== desired) {
        window.history.replaceState(null, '', desired);
      }
    } else if (isTraj) {
      window.history.replaceState(
        null, '', window.location.pathname + window.location.search,
      );
    }
  }, [trajectoriesOpen, focusRunId]);

  if (studioOpen) {
    return (
      <Suspense fallback={<main className="auth-page" role="status">{t('studio.loading')}</main>}>
        <MoleculeStudio />
      </Suspense>
    );
  }

  return (
    <div className="app-shell">
      <TopBar />
      {bootError ? (
        <GlobalErrorBar message={bootError} retry={() => void retryBootstrap()} />
      ) : null}
      <div
        className={[
          'app-main',
          sidebarCollapsed ? 'app-main--sidebar-collapsed' : '',
          inspectorOpen ? '' : 'app-main--inspector-collapsed',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {creditsOpen ? (
          <CreditsPage />
        ) : settingsOpen ? (
          <SettingsPage />
        ) : trajectoriesOpen ? (
          <>
            <TrajectoryPage />
            {trajSidebarOpen ? (
              <div className="traj-drawer" data-testid="traj-sidebar-drawer">
                <div
                  className="traj-drawer__backdrop"
                  onClick={toggleTrajSidebar}
                  aria-hidden="true"
                />
                <div className="traj-drawer__panel">
                  <SessionSidebar />
                </div>
              </div>
            ) : null}
          </>
        ) : (
          <>
            <SessionSidebar />
            <ChatPanel />
          </>
        )}
        <InspectorPanel />
      </div>
    </div>
  );
}
