/**
 * AppShell.tsx —— 应用外壳：56px 顶栏 + 常驻左侧导航 + 主区页面（v1.24）。
 *
 * 职责：
 *  - 组合 TopBar / SessionSidebar（在所有页面常驻，通过它切换）；
 *  - 主区按当前选中项只渲染一个页面：对话（默认）/ 积分 / 设置 /
 *    分子轨迹 / 硬件拓扑 / 任务 DAG / 分子画板（#/molecule-studio 嵌入）；
 *  - 响应式：<960px 侧栏抽屉化（见 layout.css）。
 *
 * Props 契约：无 props（全部状态来自全局 store / 子组件自取）。
 * 交互行为：折叠按钮在 TopBar；data-collapsed 供测试与 CSS 断言。
 */
import { lazy, Suspense, useEffect } from 'react';
import { TopBar } from './TopBar';
import { SessionSidebar } from './SessionSidebar';
import { ConversationPanel } from './ConversationPanel';
import { ChatPanel } from '../chat/ChatPanel';
import { InspectorPage } from './InspectorPage';
import { FinancePage } from '../finance/FinancePage';
import { GlobalErrorBar } from '../common/GlobalErrorBar';
import { SettingsPage } from '../settings/SettingsPage';
import { CreditsPage } from '../settings/CreditsPage';
import { UsageLogPage } from '../settings/UsageLogPage';
import { HomePage } from '../home/HomePage';
import { TrajectoryPage } from '../chemflow/TrajectoryPage';
import { ConversationReportPage } from '../chemflow/ConversationReportPage';
import { useUiStore } from '../../store/uiStore';
import { useAppStore } from '../../store/appStore';
import { useTranslate } from '../../i18n';

const STUDIO_HASH = '#/molecule-studio';
const SETTINGS_HASH = '#/settings';
const MoleculeStudio = lazy(() => import('../molecule-studio/MoleculeStudio'));

export function AppShell(): JSX.Element {
  const t = useTranslate();
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const homeOpen = useUiStore((s) => s.homeOpen);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const creditsOpen = useUiStore((s) => s.creditsOpen);
  const usageLogOpen = useUiStore((s) => s.usageLogOpen);
  const trajectoriesOpen = useUiStore((s) => s.trajectoriesOpen);
  const reportsOpen = useUiStore((s) => s.reportsOpen);
  const inspectorPageOpen = useUiStore((s) => s.inspectorPageOpen);
  const financePageOpen = useUiStore((s) => s.financePageOpen);
  const studioOpen = useUiStore((s) => s.studioOpen);
  const conversationPanelOpen = useUiStore((s) => s.conversationPanelOpen);
  const setStudioOpen = useUiStore((s) => s.setStudioOpen);
  const openSettings = useUiStore((s) => s.openSettings);
  const openTrajectories = useUiStore((s) => s.openTrajectories);
  const openConversationReport = useUiStore((s) => s.openConversationReport);
  const closeReports = useUiStore((s) => s.closeReports);
  const closeTrajectories = useUiStore((s) => s.closeTrajectories);
  const closeHome = useUiStore((s) => s.closeHome);
  const closeUsageLog = useUiStore((s) => s.closeUsageLog);
  const focusRunId = useUiStore((s) => s.focusRunId);
  const focusReport = useUiStore((s) => s.focusReport);
  const bootError = useAppStore((s) => s.bootError);
  const retryBootstrap = useAppStore((s) => s.retryBootstrap);

  // 画板只从精确的 hash 进入。离开轨迹时先清除旧状态，防止返回首页时写回旧 run。
  useEffect(() => {
    const parse = () => {
      if (typeof window === 'undefined') return;
      const studio = window.location.hash === STUDIO_HASH;
      setStudioOpen(studio);
      if (window.location.hash === SETTINGS_HASH) {
        openSettings();
        return;
      }
      if (studio) {
        closeTrajectories();
        closeReports();
        closeHome();
        closeUsageLog();
        return;
      }
      const hash = window.location.hash;
      if (hash.startsWith('#/reports')) {
        const query = new URLSearchParams(hash.split('?')[1] ?? '');
        const conversation = query.get('conversation');
        if (conversation) {
          openConversationReport(
            conversation,
            query.get('artifact') ?? undefined,
            query.get('message') ?? undefined,
          );
        } else {
          openConversationReport('');
        }
      } else if (hash.startsWith('#/trajectories')) {
        const query = new URLSearchParams(hash.split('?')[1] ?? '');
        const conversation = query.get('conversation');
        if (conversation) {
          openConversationReport(
            conversation,
            query.get('artifact') ?? undefined,
            query.get('message') ?? undefined,
          );
        } else {
          openTrajectories(query.get('run') ?? undefined);
        }
      }
    };
    parse();
    window.addEventListener('hashchange', parse);
    return () => window.removeEventListener('hashchange', parse);
  }, [openTrajectories, openConversationReport, closeTrajectories, closeReports, closeHome, closeUsageLog, setStudioOpen, openSettings]);

  // 从侧栏切换到其它页面时，清掉画板地址（否则刷新/返回会被地址拽回画板）。
  useEffect(() => {
    if (!studioOpen) return;
    if (homeOpen || settingsOpen || creditsOpen || usageLogOpen || trajectoriesOpen || reportsOpen || inspectorPageOpen || financePageOpen) {
      if (typeof window !== 'undefined' && window.location.hash === STUDIO_HASH) {
        window.history.replaceState(
          null, '',
          window.location.pathname + window.location.search,
        );
      }
      setStudioOpen(false);
    }
  }, [studioOpen, homeOpen, settingsOpen, creditsOpen, usageLogOpen, trajectoriesOpen, reportsOpen, inspectorPageOpen, financePageOpen, setStudioOpen]);

  // 设置页（管理员入口）也支持直链 #/settings，关闭时清掉 hash。
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const base = window.location.pathname + window.location.search;
    if (settingsOpen) {
      if (window.location.hash !== SETTINGS_HASH) {
        window.history.replaceState(null, '', base + SETTINGS_HASH);
      }
    } else if (window.location.hash === SETTINGS_HASH) {
      window.history.replaceState(null, '', base);
    }
  }, [settingsOpen]);

  // 地址栏与轨迹页状态同步：打开写 hash（可分享/刷新保留），关闭清除 hash
  // （避免关闭后刷新又被深链拽回轨迹页、看不到对话）。
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const hash = window.location.hash;
    if (hash === STUDIO_HASH) return;
    const isTraj = hash.startsWith('#/trajectories');
    const isReports = hash.startsWith('#/reports');
    if (reportsOpen) {
      let desired = '#/reports';
      if (focusReport?.conversationId) {
        const q = new URLSearchParams({ conversation: focusReport.conversationId });
        if (focusReport.artifactId) q.set('artifact', focusReport.artifactId);
        if (focusReport.messageId) q.set('message', focusReport.messageId);
        desired = `#/reports?${q.toString()}`;
      }
      if (hash !== desired) {
        window.history.replaceState(null, '', desired);
      }
    } else if (trajectoriesOpen) {
      const desired = focusRunId
        ? `#/trajectories?run=${encodeURIComponent(focusRunId)}`
        : '#/trajectories';
      if (hash !== desired) {
        window.history.replaceState(null, '', desired);
      }
    } else if (isTraj || isReports) {
      window.history.replaceState(
        null, '', window.location.pathname + window.location.search,
      );
    }
  }, [trajectoriesOpen, reportsOpen, focusRunId, focusReport]);

  return (
    <div className="app-shell">
      <div
        className={[
          'app-body',
          sidebarCollapsed ? 'app-body--sidebar-collapsed' : '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <SessionSidebar />
        <div className="app-content">
          <TopBar />
          {bootError ? (
            <GlobalErrorBar message={bootError} retry={() => void retryBootstrap()} />
          ) : null}
          <div className="app-main">
            {homeOpen ? (
              <HomePage />
            ) : creditsOpen ? (
              <CreditsPage />
            ) : usageLogOpen ? (
              <UsageLogPage />
            ) : settingsOpen ? (
              <SettingsPage />
            ) : reportsOpen ? (
              <ConversationReportPage />
            ) : trajectoriesOpen ? (
              <TrajectoryPage />
            ) : inspectorPageOpen ? (
              <InspectorPage />
            ) : financePageOpen ? (
              <FinancePage />
            ) : studioOpen ? (
              <div className="app-main__studio" data-testid="studio-embed">
                <Suspense
                  fallback={<main className="auth-page" role="status">{t('studio.loading')}</main>}
                >
                  <MoleculeStudio embedded />
                </Suspense>
              </div>
            ) : (
              <div
                className={`chat-workspace${conversationPanelOpen ? '' : ' chat-workspace--no-panel'}`}
                data-testid="chat-workspace"
              >
                <ChatPanel />
                {conversationPanelOpen ? <ConversationPanel /> : null}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
