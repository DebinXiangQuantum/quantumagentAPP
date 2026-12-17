/**
 * ConversationPanel.tsx —— 对话区右侧的会话列表（v1.28）。
 *
 * 背景：用户要求把「会话列表」从左侧导航栏移到对话的右边，左侧只保留竖排导航。
 * 职责：会话列表（点击切换 activeConversationId → store 挂载会话 SSE 流）、
 *      「+ 新建」按钮（orchestrator 编排入口）、Agent 名副标题、删除会话。
 * Props 契约：无 props（数据来自 appStore / uiStore）。
 * 降级行为：会话为空 → 插画式空态文案；标题/副行 min-width:0 + 截断（§5.1）。
 */
import { useState } from 'react';
import { useUiStore } from '../../store/uiStore';
import { useAppStore } from '../../store/appStore';
import { formatRelativeTime } from '../../utils/format';
import { ConversationListSkeleton } from '../common/Skeletons';
import { useTranslate } from '../../i18n';

export function ConversationPanel(): JSX.Element {
  const t = useTranslate();
  const closeTrajectories = useUiStore((s) => s.closeTrajectories);
  const closeInspectorPage = useUiStore((s) => s.closeInspectorPage);
  const setStudioOpen = useUiStore((s) => s.setStudioOpen);
  const setConversationPanelOpen = useUiStore((s) => s.setConversationPanelOpen);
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
  /** v1.57：会话搜索（对话顶栏的放大镜聚焦到这里），按标题过滤 */
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const visibleConversations = q
    ? conversations.filter((c) => (c.title ?? '').toLowerCase().includes(q))
    : conversations;

  const agentName = (agentId: string): string =>
    agents.find((a) => a.id === agentId)?.name ?? agentId;

  /** 离开分子画板：清掉 #/molecule-studio 地址并把画板页关掉（侧栏可随时切换）。 */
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
    <aside className="conversation-panel" data-testid="conversation-panel" aria-label={t('sidebar.title')}>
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
        <button
          type="button"
          className="btn btn--sm conversation-panel__close"
          data-testid="conversation-panel-close"
          onClick={() => setConversationPanelOpen(false)}
          aria-label={t('sidebar.title')}
          title={t('sidebar.title')}
        >
          ›
        </button>
      </div>
      <div className="conversation-search">
        <input
          id="conversation-search"
          data-testid="conversation-search"
          className="input conversation-search__input"
          type="search"
          value={query}
          placeholder={t('sidebar.searchPlaceholder')}
          aria-label={t('sidebar.searchPlaceholder')}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="conversation-panel__list" data-testid="conversation-list">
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
        ) : visibleConversations.length === 0 ? (
          <div className="empty-state">
            <p className="empty-state__hint">{t('sidebar.searchEmpty')}</p>
          </div>
        ) : (
          <>
            {deleteError ? (
              <p className="session-sidebar__error" role="alert">
                {t('sidebar.deleteError', { message: deleteError })}
              </p>
            ) : null}
            <ul className="conversation-list">
              {visibleConversations.map((conv) => (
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
    </aside>
  );
}
