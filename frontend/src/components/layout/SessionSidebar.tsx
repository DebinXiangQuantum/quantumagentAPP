/**
 * SessionSidebar.tsx —— 264px 会话侧栏（design.md §5，v1.1 增底部设置入口）。
 *
 * 职责：会话列表（点击切换 activeConversationId → store 挂载会话 SSE 流）、
 *      「+ 新建」按钮（v1.1：不再选 Agent，orchestrator 编排入口）、
 *      Agent 名副标题（历史会话归属展示）、底部齿轮「设置」入口
 *      （uiStore.openSettings → 设置页覆盖侧栏+对话区）。
 * Props 契约：无 props。
 * 降级行为：会话为空 → 插画式空态文案；标题/副行 min-width:0 + 截断（§5.1）。
 */
import { useUiStore } from '../../store/uiStore';
import { useAppStore } from '../../store/appStore';
import { formatRelativeTime } from '../../utils/format';
import { ConversationListSkeleton } from '../common/Skeletons';
import { useTranslate } from '../../i18n';
import { useAuthStore } from '../../store/authStore';
import { useState } from 'react';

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

export function SessionSidebar(): JSX.Element {
  const t = useTranslate();
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  const openSettings = useUiStore((s) => s.openSettings);
  const closeTrajectories = useUiStore((s) => s.closeTrajectories);
  const closeSettings = useUiStore((s) => s.closeSettings);
  const openCredits = useUiStore((s) => s.openCredits);
  const closeCredits = useUiStore((s) => s.closeCredits);
  const openTrajectories = useUiStore((s) => s.openTrajectories);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const creditsOpen = useUiStore((s) => s.creditsOpen);
  const trajectoriesOpen = useUiStore((s) => s.trajectoriesOpen);
  const inspectorPageOpen = useUiStore((s) => s.inspectorPageOpen);
  const inspectorTab = useUiStore((s) => s.inspectorTab);
  const studioOpen = useUiStore((s) => s.studioOpen);
  const setStudioOpen = useUiStore((s) => s.setStudioOpen);
  const openHardwarePage = useUiStore((s) => s.openHardwarePage);
  const openDagPage = useUiStore((s) => s.openDagPage);
  const closeInspectorPage = useUiStore((s) => s.closeInspectorPage);
  const tenant = useAppStore((s) => s.tenant);
  const authUser = useAuthStore((s) => s.user);
  const conversations = useAppStore((s) => s.conversations);
  const agents = useAppStore((s) => s.agents);
  const activeCid = useAppStore((s) => s.activeConversationId);
  const selectConversation = useAppStore((s) => s.selectConversation);
  const createConversation = useAppStore((s) => s.createConversation);
  const deleteConversation = useAppStore((s) => s.deleteConversation);
  const booted = useAppStore((s) => s.booted);
  const bootError = useAppStore((s) => s.bootError);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const agentName = (agentId: string): string =>
    agents.find((a) => a.id === agentId)?.name ?? agentId;

  /** 离开分子画板：清掉 #/molecule-studio 地址并把画板页关掉（侧栏常驻可随时切换）。 */
  const leaveStudio = (): void => {
    if (typeof window !== 'undefined' && window.location.hash === '#/molecule-studio') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    setStudioOpen(false);
  };

  const handleCreate = (): void => {
    void createConversation();
    closeTrajectories();
    leaveStudio();
  };

  /** 删除会话（含聊天上下文、任务与附件）；主动确认，防误删历史。 */
  const handleDelete = async (cid: string, title: string): Promise<void> => {
    if (!window.confirm(t('sidebar.deleteConfirm', { title }))) return;
    setDeletingId(cid);
    setDeleteError(null);
    try {
      await deleteConversation(cid);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <aside
      className="session-sidebar"
      data-testid="session-sidebar"
      data-collapsed={String(collapsed)}
      aria-label={t('sidebar.aria')}
    >
      {/* v1.23 LangSmith 风格：工作区选择 + 主要功能导航 */}
      <div className="sidebar-workspace" data-testid="sidebar-workspace">
        <span className="sidebar-workspace__avatar" aria-hidden="true">
          {((tenant?.name ?? 'P').trim().slice(0, 1) || 'P').toUpperCase()}
        </span>
        <span className="sidebar-workspace__name truncate">
          {tenant?.name ?? t('nav.workspace')}
        </span>
        <span className="sidebar-workspace__chevron" aria-hidden="true">⌄</span>
      </div>
      <nav className="sidebar-nav" aria-label={t('sidebar.aria')}>
        <button
          type="button"
          className={`sidebar-nav__item${
            !settingsOpen && !creditsOpen && !trajectoriesOpen && !inspectorPageOpen && !studioOpen
              ? ' sidebar-nav__item--active'
              : ''
          }`}
          data-testid="nav-overview"
          onClick={() => {
            closeSettings();
            closeCredits();
            closeTrajectories();
            closeInspectorPage();
            leaveStudio();
          }}
        >
          <GridIcon />
          <span className="truncate">{t('nav.overview')}</span>
        </button>
        <button
          type="button"
          className={`sidebar-nav__item${studioOpen ? ' sidebar-nav__item--active' : ''}`}
          data-testid="nav-studio"
          onClick={() => {
            window.location.hash = '#/molecule-studio';
          }}
        >
          <StudioNavIcon />
          <span className="truncate">{t('nav.studio')}</span>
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
      </nav>
      <div className="sidebar-section-label">{t('nav.allConversations')}</div>
      <div className="panel-header">
        <span className="panel-header__title">{t('sidebar.title')}</span>
        <button
          type="button"
          className="btn btn--sm"
          onClick={handleCreate}
          title={t('sidebar.newTitle')}
        >
          {t('sidebar.new')}
        </button>
      </div>
      <div className="session-sidebar__list" data-testid="conversation-list">
        {!booted && !bootError ? (
          <ConversationListSkeleton count={4} />
        ) : conversations.length === 0 ? (
          <div className="empty-state">
            <p className="empty-state__title">{t('sidebar.empty.title')}</p>
            <p className="empty-state__hint">{t('sidebar.empty.hint')}</p>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={handleCreate}
            >
              {t('sidebar.empty.action')}
            </button>
          </div>
        ) : (
          <>
            {deleteError ? (
              <p className="session-sidebar__error" role="alert">
                {t('sidebar.deleteError', { message: deleteError })}
              </p>
            ) : null}
            <ul className="conversation-list">
              {conversations.map((conv) => (
              <li key={conv.id} className="conversation-row">
                <button
                  type="button"
                  className={[
                    'conversation-item',
                    conv.id === activeCid ? 'conversation-item--active' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  data-conversation-id={conv.id}
                  onClick={() => {
                    void selectConversation(conv.id);
                    closeTrajectories();
                    closeInspectorPage();
                    leaveStudio();
                  }}
                  aria-current={conv.id === activeCid ? 'true' : undefined}
                >
                  <span className="conversation-item__title truncate">
                    {conv.title}
                  </span>
                  <span className="conversation-item__meta mono truncate">
                    {agentName(conv.agent_id)} · {formatRelativeTime(conv.created_at)}
                  </span>
                </button>
                <button
                  type="button"
                  className="conversation-delete"
                  data-testid={`delete-conversation-${conv.id}`}
                  aria-label={t('sidebar.deleteAria', { title: conv.title })}
                  title={t('sidebar.delete')}
                  disabled={deletingId !== null}
                  onClick={() => void handleDelete(conv.id, conv.title)}
                >
                  {deletingId === conv.id ? '…' : '×'}
                </button>
              </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <div className="session-sidebar__footer">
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
          <div className="sidebar-user" data-testid="sidebar-user" title={authUser.username}>
            <span className="sidebar-user__avatar" aria-hidden="true">
              {((authUser.display_name || authUser.username || 'U').trim().slice(0, 1) || 'U').toUpperCase()}
            </span>
            <span className="sidebar-user__name truncate">
              {authUser.display_name || authUser.username}
            </span>
          </div>
        ) : null}
      </div>
    </aside>
  );
}
