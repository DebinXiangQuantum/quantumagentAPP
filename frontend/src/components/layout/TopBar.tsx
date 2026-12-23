/**
 * TopBar.tsx —— 56px 顶栏（design.md §5 v1.2 修订）。
 *
 * 职责：
 *  - 左：侧栏折叠按钮（v1.63 起产品名移到左侧工作区名，顶栏不再重复显示）；
 *  - 中：**常驻外观控件**——主题三档分段图标（dark/light/sepia，即时切换
 *    <html data-theme>）+ 语言三选下拉（self-name 文案，即时生效持久化）；
 *    **模型/思考选择器不在顶栏**（v1.3 迁入 composer 工具条，见 MessageInput）；
 *  - 右：v1.56 起只留外观控件（用户菜单已移到侧栏左下角头像）。
 *
 * Props 契约：无 props；全部来自 useAppStore / useUiStore。
 * 降级行为：tenant 未知时显示占位「—」；role 缺失按 user 降级（仅 UX 可见性）。
 */
import { useEffect, useState } from 'react';
import { useUiStore, type Language } from '../../store/uiStore';
import { useAppStore } from '../../store/appStore';
import { useTranslate } from '../../i18n';
import { getApi } from '../../api';
import type { MyCredits } from '../../types/domain';
import { ExportMenu } from '../molecule-studio/components/files/ExportMenu';
import { useAppStore as useStudioStore } from '../molecule-studio/store/appStore';
import { CommandPalette } from './CommandPalette';

/** 主题分段图标（16px 手写 SVG，token 着色）。 */
const THEME_ICONS: Record<string, JSX.Element> = {
  dark: (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M9.5 2.2a6 6 0 1 0 4.3 4.3A5 5 0 0 1 9.5 2.2z"
        className="svg-fill-current"
      />
    </svg>
  ),
  light: (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="3" className="svg-fill-current" />
      <g className="svg-stroke-current" strokeWidth="1.4" strokeLinecap="round">
        <line x1="8" y1="1.2" x2="8" y2="2.8" />
        <line x1="8" y1="13.2" x2="8" y2="14.8" />
        <line x1="1.2" y1="8" x2="2.8" y2="8" />
        <line x1="13.2" y1="8" x2="14.8" y2="8" />
        <line x1="3.2" y1="3.2" x2="4.3" y2="4.3" />
        <line x1="11.7" y1="11.7" x2="12.8" y2="12.8" />
        <line x1="3.2" y1="12.8" x2="4.3" y2="11.7" />
        <line x1="11.7" y1="4.3" x2="12.8" y2="3.2" />
      </g>
    </svg>
  ),
  sepia: (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="3.4" fill="none" strokeWidth="1.4" className="svg-stroke-current" />
      <circle cx="8" cy="8" r="1.1" className="svg-fill-current" />
    </svg>
  ),
};

const THEMES = ['dark', 'light', 'sepia'] as const;
/** 语言名用各自语言原文（self-name 惯例，不随当前语言翻译）。 */
const LANGUAGE_NAMES: Record<Language, string> = { zh: '中文', en: 'English', ja: '日本語' };
const LANGUAGES: readonly Language[] = ['zh', 'en', 'ja'];

export function TopBar(): JSX.Element {
  const t = useTranslate();
  const homeOpen = useUiStore((s) => s.homeOpen);
  const trajectoriesOpen = useUiStore((s) => s.trajectoriesOpen);
  const reportsOpen = useUiStore((s) => s.reportsOpen);
  const inspectorPageOpen = useUiStore((s) => s.inspectorPageOpen);
  const inspectorTab = useUiStore((s) => s.inspectorTab);
  const studioOpen = useUiStore((s) => s.studioOpen);
  const financePageOpen = useUiStore((s) => s.financePageOpen);
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const creditsOpen = useUiStore((s) => s.creditsOpen);
  const usageLogOpen = useUiStore((s) => s.usageLogOpen);
  const conversationPanelOpen = useUiStore((s) => s.conversationPanelOpen);
  const bumpTrajRefresh = useUiStore((s) => s.bumpTrajRefresh);
  const trajOps = useUiStore((s) => s.trajOps);
  const studioOps = useUiStore((s) => s.studioOps);
  const studioCurrent = useStudioStore((s) => s.current);
  const studioProgram = useStudioStore((s) => s.program);
  const setConversationPanelOpen = useUiStore((s) => s.setConversationPanelOpen);
  const language = useUiStore((s) => s.language);
  const setLanguage = useUiStore((s) => s.setLanguage);
  const createConversation = useAppStore((s) => s.createConversation);
  /** v1.61：通知弹层（显示积分余额 + 最近积分消耗/充值账本） */
  const [notifOpen, setNotifOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [myCredits, setMyCredits] = useState<MyCredits | null>(null);
  const [notifError, setNotifError] = useState<string | null>(null);
  useEffect(() => {
    if (!notifOpen) return;
    let cancelled = false;
    setNotifError(null);
    try {
      getApi()
        .getMyCredits()
        .then((c) => {
          if (!cancelled) setMyCredits(c);
        })
        .catch((e) => {
          if (!cancelled) setNotifError(e instanceof Error ? e.message : String(e));
        });
    } catch (e) {
      setNotifError(e instanceof Error ? e.message : String(e));
    }
    return () => {
      cancelled = true;
    };
  }, [notifOpen]);
  /** v1.59：搜索 / 通知 / + 新对话 / 全部 Agent 只在「对话」页显示；其它页面不显示这些对话专属操作 */
  const inChatPage =
    !homeOpen &&
    !settingsOpen &&
    !creditsOpen &&
    !usageLogOpen &&
    !trajectoriesOpen &&
    !inspectorPageOpen &&
    !financePageOpen &&
    !studioOpen;

  return (
    <>
      <header className="topbar">
      {/* v1.65：顶栏左侧的折叠菜单按钮已删（侧栏工作区图标即收纳按钮） */}
      <div className="topbar__left" />

      <div className="topbar__center">
        {/* v1.79：主页的欢迎语已经是页面主标题，顶栏不再重复显示「主页」 */}
        {!homeOpen ? (
          <span className="topbar__title" data-testid="topbar-title">
            {settingsOpen
              ? t('sidebar.settings')
              : creditsOpen
                ? t('nav.credits')
                : usageLogOpen
                  ? t('nav.usageLog')
                  : reportsOpen
                    ? t('nav.reports')
                    : trajectoriesOpen
                      ? t('nav.trajectories')
                    : inspectorPageOpen
                      ? t(inspectorTab === 'hardware' ? 'inspector.tab.hardware' : 'inspector.tab.dag')
                      : financePageOpen
                        ? t('nav.finance')
                        : studioOpen
                          ? t('nav.studio')
                          : t('nav.overview')}
          </span>
        ) : null}
      </div>

      <div className="topbar__right">
        {/* v1.62：会话列表收纳按钮（原会话面板头部按钮）并入顶栏图标组，仅对话页有 */}
        {inChatPage ? (
          <button
            type="button"
            className="topbar__icon"
            data-testid="chat-topbar-conversation-toggle"
            aria-pressed={conversationPanelOpen}
            aria-label={t(
              conversationPanelOpen
                ? 'chat.topbar.conversationHide'
                : 'chat.topbar.conversationShow',
            )}
            data-tip={t(
              conversationPanelOpen
                ? 'chat.topbar.conversationHide'
                : 'chat.topbar.conversationShow',
            )}
            onClick={() => setConversationPanelOpen(!conversationPanelOpen)}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
              <rect x="2" y="2.5" width="12" height="11" rx="1.5" fill="none" strokeWidth="1.4" className="svg-stroke-current" />
              <line x1="9.5" y1="2.5" x2="9.5" y2="13.5" strokeWidth="1.4" className="svg-stroke-current" />
            </svg>
          </button>
        ) : null}
        {/* v1.70：轨迹页的 解读 / 删除此记录 / 清空旧记录 也进顶栏图标组（TrajectoryPage 注册） */}
        {trajOps ? (
          <>
            <button
              type="button"
              className="topbar__icon"
              data-testid="interpret-molecule"
              onClick={trajOps.interpret}
              disabled={!trajOps.canInterpret}
              aria-label={t('trajectory.askAgent')}
              data-tip={t('trajectory.askAgent')}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                <rect x="3.4" y="5" width="9.2" height="6.8" rx="1.7" fill="none" strokeWidth="1.4" className="svg-stroke-current" />
                <circle cx="6.3" cy="8.4" r="0.9" className="svg-fill-current" />
                <circle cx="9.7" cy="8.4" r="0.9" className="svg-fill-current" />
                <line x1="8" y1="5" x2="8" y2="3.1" strokeWidth="1.4" strokeLinecap="round" className="svg-stroke-current" />
                <circle cx="8" cy="2.3" r="0.8" className="svg-fill-current" />
                <line x1="5.7" y1="11.8" x2="5.7" y2="13.2" strokeWidth="1.4" strokeLinecap="round" className="svg-stroke-current" />
                <line x1="10.3" y1="11.8" x2="10.3" y2="13.2" strokeWidth="1.4" strokeLinecap="round" className="svg-stroke-current" />
              </svg>
            </button>
            <button
              type="button"
              className="topbar__icon"
              data-testid="delete-run"
              onClick={trajOps.remove}
              disabled={!trajOps.canDelete}
              aria-label={t('trajectory.deleteRun')}
              data-tip={t('trajectory.deleteRun')}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d="M2.5 4.2h11M6 4.2V2.8h4v1.4M4 4.2l.6 8.6h6.8l.6-8.6"
                  fill="none"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="svg-stroke-current"
                />
              </svg>
            </button>
            <button
              type="button"
              className="topbar__icon"
              data-testid="clear-trajectories"
              onClick={trajOps.clear}
              disabled={!trajOps.canClear}
              aria-label={t('trajectory.clearOld')}
              data-tip={t('trajectory.clearOld')}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                <line x1="2.8" y1="4.2" x2="10.4" y2="4.2" strokeWidth="1.4" strokeLinecap="round" className="svg-stroke-current" />
                <line x1="2.8" y1="7.6" x2="8" y2="7.6" strokeWidth="1.4" strokeLinecap="round" className="svg-stroke-current" />
                <line x1="2.8" y1="11" x2="6" y2="11" strokeWidth="1.4" strokeLinecap="round" className="svg-stroke-current" />
                <line x1="10.6" y1="8.4" x2="13.6" y2="11.4" strokeWidth="1.4" strokeLinecap="round" className="svg-stroke-current" />
                <line x1="13.6" y1="8.4" x2="10.6" y2="11.4" strokeWidth="1.4" strokeLinecap="round" className="svg-stroke-current" />
              </svg>
            </button>
          </>
        ) : null}
        {/* v1.69：轨迹页把「刷新」做成顶栏图标（页面头部按钮已删） */}
        {trajectoriesOpen ? (
          <button
            type="button"
            className="topbar__icon"
            data-testid="topbar-trajectories-refresh"
            aria-label={t('trajectory.refresh')}
            data-tip={t('trajectory.refresh')}
            onClick={bumpTrajRefresh}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M13.2 8a5.2 5.2 0 1 1-1.5-3.7"
                fill="none"
                strokeWidth="1.4"
                strokeLinecap="round"
                className="svg-stroke-current"
              />
              <path
                d="M13.4 1.9v3.3h-3.3"
                fill="none"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="svg-stroke-current"
              />
            </svg>
          </button>
        ) : null}
        {/* 分子画板：上传 / 下载 / 发给 Agent 与搜索统一为顶栏图标（由 MoleculeStudio 注册动作） */}
        {studioOpen ? (
          <>
            <button
              type="button"
              className="topbar__icon"
              data-testid="studio-upload"
              aria-label={t('studio.upload')}
              data-tip={t('studio.upload')}
              disabled={!studioOps?.canUpload}
              onClick={studioOps?.openUpload}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M8 10.5V2.8M8 2.8 5 5.8M8 2.8l3 3" fill="none" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="svg-stroke-current" />
                <path d="M2.8 10.8v1.8h10.4v-1.8" fill="none" strokeWidth="1.4" strokeLinecap="round" className="svg-stroke-current" />
              </svg>
            </button>
            <ExportMenu
              variant="icon"
              current={studioCurrent}
              code={studioProgram}
              disabled={!studioOps?.canDownload}
            />
            <button
              type="button"
              className="topbar__icon"
              data-testid="studio-send-to-chat"
              aria-label={t('studio.sendToChat')}
              data-tip={t('studio.sendToChat')}
              disabled={!studioOps?.canSend || Boolean(studioOps?.busy)}
              onClick={studioOps?.send}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M13.6 2.4 2.6 6.7l4.4 1.4 1.4 4.4 5.2-10.1z" fill="none" strokeWidth="1.4" strokeLinejoin="round" className="svg-stroke-current" />
                <path d="m7 8.1 6.6-5.7" fill="none" strokeWidth="1.4" strokeLinecap="round" className="svg-stroke-current" />
              </svg>
            </button>
          </>
        ) : null}
        {/* v1.61：搜索 / 通知 每个页面都有；+ 新对话 仍只在对话页 */}
        <button
          type="button"
          className="topbar__icon"
          data-testid="chat-topbar-search" 
          aria-label={t('chat.topbar.search')}
          data-tip={t('chat.topbar.search')}
          onClick={() => setPaletteOpen(true)}
        >
          <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.6" fill="none" strokeWidth="1.4" className="svg-stroke-current" />
            <line x1="10.5" y1="10.5" x2="14" y2="14" strokeWidth="1.4" strokeLinecap="round" className="svg-stroke-current" />
          </svg>
        </button>
        <button
          type="button"
          className="topbar__icon"
          data-testid="chat-topbar-notifications"
          aria-label={t('chat.topbar.notifications')}
          data-tip={t('chat.topbar.notifications')}
          onClick={() => setNotifOpen((v) => !v)}
        >
          <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M8 2a4 4 0 0 0-4 4v2.2L2.8 11h10.4L12 8.2V6a4 4 0 0 0-4-4z"
              fill="none"
              strokeWidth="1.4"
              strokeLinejoin="round"
              className="svg-stroke-current"
            />
            <path d="M6.4 12.6a1.8 1.8 0 0 0 3.2 0" fill="none" strokeWidth="1.4" className="svg-stroke-current" />
          </svg>
        </button>
        {notifOpen ? (
          <div className="topbar__notif" data-testid="chat-topbar-notif-pop" role="status">
            <div className="topbar__notif-head">{t('notifications.title')}</div>
            {myCredits ? (
              <>
                <div className="topbar__notif-balance">
                  {t('notifications.balance', {
                    balance: Math.round(myCredits.balance * 1000) / 1000,
                  })}
                </div>
                {myCredits.ledger.length === 0 ? (
                  <div className="topbar__notif-empty">{t('notifications.empty')}</div>
                ) : (
                  <ul className="topbar__notif-list">
                    {myCredits.ledger.slice(0, 6).map((e) => (
                      <li key={e.id} className="topbar__notif-item">
                        <span className="topbar__notif-kind">
                          {e.amount >= 0 ? t('notifications.topup') : t('notifications.charge')}
                        </span>
                        <span
                          className={`topbar__notif-amount mono${e.amount >= 0 ? ' is-pos' : ''}`}
                        >
                          {e.amount >= 0 ? '+' : ''}
                          {Math.round(e.amount * 1000) / 1000}
                        </span>
                        <span className="topbar__notif-time mono">
                          {e.ts.replace('T', ' ').slice(5, 16)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : notifError ? (
              <div className="topbar__notif-empty">{notifError}</div>
            ) : (
              <div className="topbar__notif-empty">{t('notifications.loading')}</div>
            )}
          </div>
        ) : null}
        {inChatPage ? (
          <button
            type="button"
            className="btn btn--primary btn--sm"
            data-testid="hero-new-chat-top"
            onClick={() => void createConversation()}
          >
            + {t('hero.newChatShort')}
          </button>
        ) : null}
        <div
          className="segmented segmented--topbar"
          role="group"
          aria-label={t('topbar.theme')}
        >
          {THEMES.map((id) => (
            <button
              key={id}
              type="button"
              className="segmented__btn"
              data-testid={`topbar-theme-${id}`}
              aria-pressed={theme === id}
              onClick={() => setTheme(id)}
              title={t(`theme.${id}`)}
              aria-label={t(`theme.${id}`)}
            >
              {THEME_ICONS[id]}
            </button>
          ))}
        </div>
        <select
          className="select select--topbar select--language"
          data-testid="topbar-language"
          value={language}
          onChange={(e) => setLanguage(e.target.value as Language)}
          aria-label={t('topbar.language')}
        >
          {LANGUAGES.map((id) => (
            <option key={id} value={id}>
              {LANGUAGE_NAMES[id]}
            </option>
          ))}
        </select>
        {/* v1.56：顶栏右侧的用户/退出、租户编号、连接灯已删除——
            用户操作（含退出登录）收进左下角用户头像的弹出菜单 */}
      </div>
      </header>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </>
  );
}
