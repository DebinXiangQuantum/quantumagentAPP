/**
 * SessionSidebar.tsx —— 左侧竖排导航栏（v1.28 调整）。
 *
 * 背景：会话列表已移到对话区右侧（见 ConversationPanel），左侧只保留竖排导航。
 * 职责：工作区行 + 主要功能导航（对话/分子画板/分子轨迹/积分与倍率/硬件拓扑/任务 DAG）
 *      + 底部齿轮「设置」入口 + 用户行（v1.56 点击弹出菜单：邀请/主题/文档/帮助/退出）。
 * Props 契约：无 props（状态来自 uiStore / appStore）。
 */
import { useEffect, useRef, useState } from 'react';
import { useUiStore } from '../../store/uiStore';
import { useTranslate } from '../../i18n';
import { useAuthStore } from '../../store/authStore';
import { FINANCE_ROUTES } from '../finance/financeRoutes';

/** 齿轮图标（16px，stroke 跟随文字色）。 */
/** IBM Carbon "settings" 齿轮图标（16px，外齿圈 + 中孔，经典齿轮形状）。 */
function GearIcon(): JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M14.94 5.76l-1.32-.28a5.9 5.9 0 00-.46-1.11l.74-1.13-1.65-1.65-1.13.74c-.35-.19-.72-.34-1.11-.46L9.73.56h-2.33l-.28 1.31c-.4.12-.77.27-1.12.46l-1.13-.74L3.23 3.24l.74 1.13c-.2.35-.35.72-.47 1.11l-1.31.28v2.33l1.31.28c.12.4.27.77.47 1.12l-.74 1.13 1.65 1.65 1.13-.74c.35.2.72.35 1.11.47l.28 1.31h2.33l.28-1.31c.39-.12.76-.27 1.11-.47l1.13.75 1.65-1.65-.74-1.13c.19-.35.34-.72.46-1.11l1.31-.28V5.76zM7.94 10.5a2.5 2.5 0 110-5 2.5 2.5 0 010 5z"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  );
}

/** 导航图标（16px，stroke 跟随文字色）。 */
function GridIcon(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2" y="2" width="5" height="5" rx="1.2" fill="none" strokeWidth="1.4" className="svg-stroke-current" />
      <rect x="9" y="2" width="5" height="5" rx="1.2" fill="none" strokeWidth="1.4" className="svg-stroke-current" />
      <rect x="2" y="9" width="5" height="5" rx="1.2" fill="none" strokeWidth="1.4" className="svg-stroke-current" />
      <rect x="9" y="9" width="5" height="5" rx="1.2" fill="none" strokeWidth="1.4" className="svg-stroke-current" />
    </svg>
  );
}

function ChatNavIcon(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3.6 3.4h8.8a1.5 1.5 0 0 1 1.5 1.5v4.4a1.5 1.5 0 0 1-1.5 1.5H7L4.2 13v-2.2H3.6a1.5 1.5 0 0 1-1.5-1.5V4.9a1.5 1.5 0 0 1 1.5-1.5z"
        fill="none"
        strokeWidth="1.4"
        strokeLinejoin="round"
        className="svg-stroke-current"
      />
      <circle cx="5.9" cy="7.4" r="0.8" className="svg-fill-current" />
      <circle cx="8" cy="7.4" r="0.8" className="svg-fill-current" />
      <circle cx="10.1" cy="7.4" r="0.8" className="svg-fill-current" />
    </svg>
  );
}

function StudioNavIcon(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="4" cy="4.5" r="1.7" className="svg-fill-current" />
      <circle cx="12" cy="4.5" r="1.7" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
      <circle cx="8" cy="12" r="1.7" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
      <line x1="5.2" y1="5.6" x2="6.9" y2="10.6" strokeWidth="1.3" className="svg-stroke-current" />
      <line x1="10.8" y1="5.6" x2="9.1" y2="10.6" strokeWidth="1.3" className="svg-stroke-current" />
    </svg>
  );
}

function TrajNavIcon(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="3" cy="4" r="1.5" className="svg-fill-current" />
      <circle cx="3" cy="8" r="1.5" className="svg-fill-current" />
      <circle cx="3" cy="12" r="1.5" className="svg-fill-current" />
      <rect x="6" y="3.25" width="9" height="1.5" className="svg-fill-current" />
      <rect x="6" y="7.25" width="9" height="1.5" className="svg-fill-current" />
      <rect x="6" y="11.25" width="9" height="1.5" className="svg-fill-current" />
    </svg>
  );
}

function CreditsNavIcon(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" fill="none" strokeWidth="1.4" className="svg-stroke-current" />
      <path d="M8 4.5v7M6 6.2h3a1.3 1.3 0 0 1 0 2.6H7a1.3 1.3 0 0 0 0 2.6h3" fill="none" strokeWidth="1.2" strokeLinecap="round" className="svg-stroke-current" />
    </svg>
  );
}

function UsageLogNavIcon(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.5" y="2" width="11" height="12" rx="1.5" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
      <line x1="5" y1="5.5" x2="11" y2="5.5" strokeWidth="1.2" className="svg-stroke-current" />
      <line x1="5" y1="8" x2="11" y2="8" strokeWidth="1.2" className="svg-stroke-current" />
      <line x1="5" y1="10.5" x2="8.5" y2="10.5" strokeWidth="1.2" className="svg-stroke-current" />
    </svg>
  );
}

function HardwareNavIcon(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2" y="2" width="5" height="4" rx="1" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
      <rect x="9" y="10" width="5" height="4" rx="1" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
      <line x1="4.5" y1="6" x2="4.5" y2="12" strokeWidth="1.2" className="svg-stroke-current" />
      <line x1="4.5" y1="12" x2="9" y2="12" strokeWidth="1.2" className="svg-stroke-current" />
    </svg>
  );
}

function DagNavIcon(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="3" cy="3.5" r="1.5" className="svg-fill-current" />
      <circle cx="8" cy="8" r="1.5" className="svg-fill-current" />
      <circle cx="13" cy="12.5" r="1.5" className="svg-fill-current" />
      <line x1="4.2" y1="4.5" x2="7" y2="7" strokeWidth="1.2" className="svg-stroke-current" />
      <line x1="9.2" y1="9" x2="12" y2="11.5" strokeWidth="1.2" className="svg-stroke-current" />
    </svg>
  );
}

function FinanceNavIcon(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2 13.5h12" strokeWidth="1.3" strokeLinecap="round" className="svg-stroke-current" />
      <path d="M2.5 10.5l3.2-3.2 2.4 2 3.1-4.1 2.3 2" fill="none" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="svg-stroke-current" />
      <circle cx="12.5" cy="3.5" r="1.4" className="svg-fill-current" />
    </svg>
  );
}

export function SessionSidebar(): JSX.Element {
  const t = useTranslate();
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const homeOpen = useUiStore((s) => s.homeOpen);
  const openHome = useUiStore((s) => s.openHome);
  const closeHome = useUiStore((s) => s.closeHome);
  const openSettings = useUiStore((s) => s.openSettings);
  const closeTrajectories = useUiStore((s) => s.closeTrajectories);
  const closeSettings = useUiStore((s) => s.closeSettings);
  const openCredits = useUiStore((s) => s.openCredits);
  const closeCredits = useUiStore((s) => s.closeCredits);
  const openTrajectories = useUiStore((s) => s.openTrajectories);
  const openConversationReport = useUiStore((s) => s.openConversationReport);
  const closeReports = useUiStore((s) => s.closeReports);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const creditsOpen = useUiStore((s) => s.creditsOpen);
  const usageLogOpen = useUiStore((s) => s.usageLogOpen);
  const openUsageLog = useUiStore((s) => s.openUsageLog);
  const trajectoriesOpen = useUiStore((s) => s.trajectoriesOpen);
  const reportsOpen = useUiStore((s) => s.reportsOpen);
  const inspectorPageOpen = useUiStore((s) => s.inspectorPageOpen);
  const inspectorTab = useUiStore((s) => s.inspectorTab);
  const financePageOpen = useUiStore((s) => s.financePageOpen);
  const financePath = useUiStore((s) => s.financePath);
  const openFinancePage = useUiStore((s) => s.openFinancePage);
  const closeFinancePage = useUiStore((s) => s.closeFinancePage);
  const setFinancePath = useUiStore((s) => s.setFinancePath);
  const studioOpen = useUiStore((s) => s.studioOpen);
  const setStudioOpen = useUiStore((s) => s.setStudioOpen);
  const openHardwarePage = useUiStore((s) => s.openHardwarePage);
  const openDagPage = useUiStore((s) => s.openDagPage);
  const closeInspectorPage = useUiStore((s) => s.closeInspectorPage);
  const authUser = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  /** v1.56：左下角用户菜单（点击头像弹出：邀请 / 主题 / 文档 / 帮助 / 退出） */
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!userMenuOpen) return;
    const onDocDown = (e: MouseEvent): void => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
        setThemeMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setUserMenuOpen(false);
        setThemeMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [userMenuOpen]);
  /** 离开分子画板：清掉 #/molecule-studio 地址并把画板页关掉（侧栏常驻可随时切换）。 */
  const leaveStudio = (): void => {
    if (typeof window !== 'undefined' && window.location.hash === '#/molecule-studio') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    setStudioOpen(false);
  };

  return (
    <aside
      className="session-sidebar"
      data-testid="session-sidebar"
      data-collapsed={String(collapsed)}
      aria-label={t('sidebar.aria')}
    >
      {/* v1.23 LangSmith 风格：工作区选择 + 主要功能导航 */}
      <div
        className={`sidebar-workspace${homeOpen ? ' sidebar-workspace--active' : ''}`}
        data-testid="sidebar-workspace"
      >
        {/* v1.55：左侧工作区图标本身就是收纳按钮（点一下收起 / 再点展开） */}
        <button
          type="button"
          className="sidebar-workspace__avatar sidebar-workspace__avatar--btn"
          data-testid="sidebar-collapse"
          aria-label={t('topbar.toggleSidebar')}
          aria-expanded={!collapsed}
          title={t('topbar.toggleSidebar')}
          onClick={() => setSidebarCollapsed(!collapsed)}
        >
          <GridIcon />
        </button>
        <button
          type="button"
          className="sidebar-workspace__name sidebar-workspace__name--btn truncate"
          data-testid="sidebar-workspace-home"
          title={t('nav.home')}
          aria-label={t('nav.home')}
          onClick={() => {
            leaveStudio();
            openHome();
          }}
        >
          {t('topbar.product')}
        </button>
      </div>
      <nav className="sidebar-nav" aria-label={t('sidebar.aria')}>
        <button
          type="button"
          className={`sidebar-nav__item${
            !homeOpen && !settingsOpen && !creditsOpen && !usageLogOpen && !trajectoriesOpen && !reportsOpen && !inspectorPageOpen && !financePageOpen && !studioOpen
              ? ' sidebar-nav__item--active'
              : ''
          }`}
          data-testid="nav-overview"
          onClick={() => {
            closeHome();
            closeSettings();
            closeCredits();
            closeTrajectories();
            closeReports();
            closeInspectorPage();
            closeFinancePage();
            leaveStudio();
          }}
        >
          <ChatNavIcon />
          <span className="truncate">{t('nav.overview')}</span>
        </button>
        <button
          type="button"
          className={`sidebar-nav__item${studioOpen ? ' sidebar-nav__item--active' : ''}`}
          data-testid="nav-studio"
          onClick={() => {
            // v1.65：先关掉其它页面再进画板，否则 AppShell 的画板守卫会把刚进的画板又关掉
            closeSettings();
            closeCredits();
            closeTrajectories();
            closeReports();
            closeInspectorPage();
            closeFinancePage();
            window.location.hash = '#/molecule-studio';
          }}
        >
          <StudioNavIcon />
          <span className="truncate">{t('nav.studio')}</span>
        </button>
        <button
          type="button"
          className={`sidebar-nav__item${reportsOpen ? ' sidebar-nav__item--active' : ''}`}
          data-testid="nav-reports"
          onClick={() => {
            leaveStudio();
            openConversationReport('');
          }}
        >
          <TrajNavIcon />
          <span className="truncate">{t('nav.reports')}</span>
        </button>
        <button
          type="button"
          className={`sidebar-nav__item${trajectoriesOpen ? ' sidebar-nav__item--active' : ''}`}
          data-testid="nav-trajectories"
          onClick={() => {
            leaveStudio();
            openTrajectories();
          }}
        >
          <TrajNavIcon />
          <span className="truncate">{t('nav.trajectories')}</span>
        </button>
        <button
          type="button"
          className={`sidebar-nav__item${creditsOpen ? ' sidebar-nav__item--active' : ''}`}
          data-testid="nav-credits"
          onClick={() => {
            leaveStudio();
            openCredits();
          }}
        >
          <CreditsNavIcon />
          <span className="truncate">{t('nav.credits')}</span>
        </button>
        <button
          type="button"
          className={`sidebar-nav__item${usageLogOpen ? ' sidebar-nav__item--active' : ''}`}
          data-testid="nav-usage-log"
          onClick={() => {
            leaveStudio();
            openUsageLog();
          }}
        >
          <UsageLogNavIcon />
          <span className="truncate">{t('nav.usageLog')}</span>
        </button>
        <button
          type="button"
          className={`sidebar-nav__item${
            inspectorPageOpen && inspectorTab === 'hardware' ? ' sidebar-nav__item--active' : ''
          }`}
          data-testid="nav-hardware"
          onClick={() => {
            leaveStudio();
            openHardwarePage();
          }}
        >
          <HardwareNavIcon />
          <span className="truncate">{t('inspector.tab.hardware')}</span>
        </button>
        <button
          type="button"
          className={`sidebar-nav__item${
            inspectorPageOpen && inspectorTab === 'dag' ? ' sidebar-nav__item--active' : ''
          }`}
          data-testid="nav-dag"
          onClick={() => {
            leaveStudio();
            openDagPage();
          }}
        >
          <DagNavIcon />
          <span className="truncate">{t('inspector.tab.dag')}</span>
        </button>
        {/* v1.43/v1.60；v1.67：子卡片字面意义「一直展开」；v1.68 删箭头（子项一直可见，不再需要箭头） */}
        <button
          type="button"
          className={`sidebar-nav__item sidebar-nav__item--submenu${
            financePageOpen ? ' sidebar-nav__item--active' : ''
          }`}
          data-testid="nav-finance"
          aria-expanded
          onClick={() => {
            if (!financePageOpen) {
              leaveStudio();
              openFinancePage();
              return;
            }
            if (financePath !== '/home') {
              setFinancePath('/home');
            }
          }}
        >
          <FinanceNavIcon />
          <span className="truncate">{t('nav.finance')}</span>
        </button>
        <div
          className="sidebar-subnav"
          data-testid="finance-subnav"
          role="group"
          aria-label={t('nav.finance')}
        >
          {FINANCE_ROUTES.map((route) => (
            <button
              key={route.key}
              type="button"
              className={`sidebar-subnav__item${
                financePageOpen && financePath === route.path
                  ? ' sidebar-subnav__item--active'
                  : ''
              }`}
              data-testid={`nav-finance-${route.key}`}
              onClick={() => {
                if (!financePageOpen) {
                  leaveStudio();
                  openFinancePage(route.path);
                  return;
                }
                setFinancePath(route.path);
              }}
            >
              <span className="truncate">{t(`finance.nav.${route.key}`)}</span>
            </button>
          ))}
        </div>
      </nav>
      <div className="session-sidebar__footer" ref={userMenuRef}>
        <button
          type="button"
          className="session-sidebar__settings"
          data-testid="open-settings"
          onClick={() => {
            leaveStudio();
            openSettings();
          }}
          aria-label={t('sidebar.settings')}
        >
          <GearIcon />
          <span className="truncate">{t('sidebar.settings')}</span>
        </button>
        {authUser ? (
          <div className="sidebar-user-wrap">
            {userMenuOpen ? (
              <div className="sidebar-user-menu" data-testid="sidebar-user-menu" role="menu">
                <div className="sidebar-user-menu__head">
                  <span className="sidebar-user-menu__avatar" aria-hidden="true">
                    {((authUser.display_name || authUser.username || 'U').trim().slice(0, 1) || 'U').toUpperCase()}
                  </span>
                  <span className="sidebar-user-menu__meta">
                    <span className="sidebar-user-menu__name truncate">
                      {authUser.display_name || authUser.username}
                    </span>
                    {authUser.email ? (
                      <span className="sidebar-user-menu__email truncate">{authUser.email}</span>
                    ) : null}
                  </span>
                </div>
                <div className="sidebar-user-menu__sep" />
                <a
                  className="sidebar-user-menu__item"
                  href="https://github.com/DebinXiangQuantum/quantumagentAPP/invitations"
                  target="_blank"
                  rel="noreferrer"
                  role="menuitem"
                >
                  {t('usermenu.invitations')}
                </a>
                <button
                  type="button"
                  className="sidebar-user-menu__item"
                  data-testid="usermenu-theme"
                  role="menuitem"
                  aria-expanded={themeMenuOpen}
                  onClick={() => setThemeMenuOpen((v) => !v)}
                >
                  {t('usermenu.theme')}
                </button>
                {themeMenuOpen ? (
                  <div className="sidebar-user-menu__themes" data-testid="usermenu-themes">
                    {(['light', 'dark', 'sepia'] as const).map((id) => (
                      <button
                        key={id}
                        type="button"
                        className={`sidebar-user-menu__theme${theme === id ? ' sidebar-user-menu__theme--active' : ''}`}
                        data-testid={`usermenu-theme-${id}`}
                        aria-pressed={theme === id}
                        onClick={() => setTheme(id)}
                      >
                        {t(`theme.${id}`)}
                      </button>
                    ))}
                  </div>
                ) : null}
                <a
                  className="sidebar-user-menu__item"
                  href="https://github.com/DebinXiangQuantum/quantumagentAPP#readme"
                  target="_blank"
                  rel="noreferrer"
                  role="menuitem"
                >
                  {t('usermenu.documentation')}
                </a>
                <a
                  className="sidebar-user-menu__item"
                  href="https://github.com/DebinXiangQuantum/quantumagentAPP/issues"
                  target="_blank"
                  rel="noreferrer"
                  role="menuitem"
                >
                  {t('usermenu.getHelp')}
                </a>
                <div className="sidebar-user-menu__sep" />
                <button
                  type="button"
                  className="sidebar-user-menu__item sidebar-user-menu__item--danger"
                  data-testid="usermenu-logout"
                  role="menuitem"
                  onClick={() => {
                    setUserMenuOpen(false);
                    setThemeMenuOpen(false);
                    void logout();
                  }}
                >
                  {t('usermenu.logout')}
                </button>
              </div>
            ) : null}
            <button
              type="button"
              className="sidebar-user sidebar-user--btn"
              data-testid="sidebar-user"
              title={authUser.username}
              aria-haspopup="menu"
              aria-expanded={userMenuOpen}
              onClick={() => setUserMenuOpen((v) => !v)}
            >
              <span className="sidebar-user__avatar" aria-hidden="true">
                {((authUser.display_name || authUser.username || 'U').trim().slice(0, 1) || 'U').toUpperCase()}
              </span>
              <span className="sidebar-user__name truncate">
                {authUser.display_name || authUser.username}
              </span>
            </button>
          </div>
        ) : null}
      </div>
    </aside>
  );
}
