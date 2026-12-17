/**
 * TopBar.tsx —— 56px 顶栏（design.md §5 v1.2 修订）。
 *
 * 职责：
 *  - 左：侧栏折叠按钮 + 产品名（i18n：topbar.product）；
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
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const trajectoriesOpen = useUiStore((s) => s.trajectoriesOpen);
  const inspectorPageOpen = useUiStore((s) => s.inspectorPageOpen);
  const inspectorTab = useUiStore((s) => s.inspectorTab);
  const studioOpen = useUiStore((s) => s.studioOpen);
  const financePageOpen = useUiStore((s) => s.financePageOpen);
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const creditsOpen = useUiStore((s) => s.creditsOpen);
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
    !settingsOpen &&
    !creditsOpen &&
    !trajectoriesOpen &&
    !inspectorPageOpen &&
    !financePageOpen &&
    !studioOpen;

  return (
    <>
      <header className="topbar">
      <div className="topbar__left">
        <button
          type="button"
          className="icon-btn"
          data-testid="toggle-sidebar"
          onClick={toggleSidebar}
          aria-label={t('topbar.toggleSidebar')}
          title={t('topbar.toggleSidebar')}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="1" y="2" width="14" height="1.5" className="svg-fill-current" />
            <rect x="1" y="7.25" width="14" height="1.5" className="svg-fill-current" />
            <rect x="1" y="12.5" width="14" height="1.5" className="svg-fill-current" />
          </svg>
        </button>
        <span className="topbar__product">{t('topbar.product')}</span>
        {/* v1.58/v1.59：「全部 Agent」只在对话页显示 */}
        {inChatPage ? (
          <button type="button" className="topbar__agents" data-testid="chat-topbar-agents">
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
              <rect x="2" y="2" width="5" height="5" rx="1.2" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
              <rect x="9" y="2" width="5" height="5" rx="1.2" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
              <rect x="2" y="9" width="5" height="5" rx="1.2" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
              <rect x="9" y="9" width="5" height="5" rx="1.2" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
            </svg>
            <span className="truncate">{t('chat.topbar.allAgents')}</span>
            <span className="topbar__chev" aria-hidden="true">⌄</span>
          </button>
        ) : null}
      </div>

      <div className="topbar__center">
        <span className="topbar__title" data-testid="topbar-title">
          {settingsOpen
            ? t('sidebar.settings')
            : creditsOpen
              ? t('nav.credits')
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
      </div>

      <div className="topbar__right">
        {/* v1.61：搜索 / 通知 每个页面都有；+ 新对话 仍只在对话页 */}
        <button
          type="button"
          className="topbar__icon"
          data-testid="chat-topbar-search"
          aria-label={t('chat.topbar.search')}
          title={t('chat.topbar.search')}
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
          title={t('chat.topbar.notifications')}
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
