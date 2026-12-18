/**
 * CommandPalette.tsx —— 顶栏「搜索」打开的全局命令面板（v1.61，参考 LangSmith）。
 *
 * 职责：居中弹层 + 搜索框（自动聚焦）+ 资源列表（页面 / 会话），支持
 *  ↑↓ 选择、Enter 执行、Esc / 点遮罩关闭；输入即按标题过滤。
 * Props 契约：{ open: boolean; onClose: () => void }。
 * 交互：任一条目执行后自动 onClose；空结果给出提示。
 */
import { useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { useUiStore } from '../../store/uiStore';
import { useAppStore } from '../../store/appStore';
import { useTranslate } from '../../i18n';

interface PaletteItem {
  id: string;
  label: string;
  hint?: string;
  group: 'pages' | 'conversations';
  run: () => void;
}

function PageIcon(): JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2" y="2" width="5" height="5" rx="1.2" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
      <rect x="9" y="2" width="5" height="5" rx="1.2" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
      <rect x="2" y="9" width="5" height="5" rx="1.2" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
      <rect x="9" y="9" width="5" height="5" rx="1.2" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
    </svg>
  );
}

function ChatIcon(): JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3 3h10v7H7l-3 3V3z"
        fill="none"
        strokeWidth="1.3"
        strokeLinejoin="round"
        className="svg-stroke-current"
      />
    </svg>
  );
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }): JSX.Element | null {
  const t = useTranslate();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const conversations = useAppStore((s) => s.conversations);
  const selectConversation = useAppStore((s) => s.selectConversation);

  const openHome = useUiStore((s) => s.openHome);
  const closeHome = useUiStore((s) => s.closeHome);
  const openSettings = useUiStore((s) => s.openSettings);
  const openCredits = useUiStore((s) => s.openCredits);
  const openTrajectories = useUiStore((s) => s.openTrajectories);
  const openHardwarePage = useUiStore((s) => s.openHardwarePage);
  const openDagPage = useUiStore((s) => s.openDagPage);
  const openFinancePage = useUiStore((s) => s.openFinancePage);
  const closeSettings = useUiStore((s) => s.closeSettings);
  const closeCredits = useUiStore((s) => s.closeCredits);
  const openUsageLog = useUiStore((s) => s.openUsageLog);
  const closeUsageLog = useUiStore((s) => s.closeUsageLog);
  const closeTrajectories = useUiStore((s) => s.closeTrajectories);
  const closeInspectorPage = useUiStore((s) => s.closeInspectorPage);
  const closeFinancePage = useUiStore((s) => s.closeFinancePage);
  const setStudioOpen = useUiStore((s) => s.setStudioOpen);

  const goHome = (): void => {
    closeHome();
    closeUsageLog();
    closeSettings();
    closeCredits();
    closeTrajectories();
    closeInspectorPage();
    closeFinancePage();
    setStudioOpen(false);
    if (typeof window !== 'undefined' && window.location.hash === '#/molecule-studio') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  };

  const pages: PaletteItem[] = useMemo(
    () => [
      { id: 'page-chat', label: t('nav.overview'), group: 'pages', run: goHome },
      { id: 'page-home', label: t('nav.home'), group: 'pages', run: openHome },
      {
        id: 'page-studio',
        label: t('nav.studio'),
        group: 'pages',
        run: () => {
          window.location.hash = '#/molecule-studio';
        },
      },
      { id: 'page-trajectories', label: t('nav.trajectories'), group: 'pages', run: openTrajectories },
      { id: 'page-credits', label: t('nav.credits'), group: 'pages', run: openCredits },
      { id: 'page-usage-log', label: t('nav.usageLog'), group: 'pages', run: openUsageLog },
      { id: 'page-hardware', label: t('inspector.tab.hardware'), group: 'pages', run: openHardwarePage },
      { id: 'page-dag', label: t('inspector.tab.dag'), group: 'pages', run: openDagPage },
      { id: 'page-finance', label: t('nav.finance'), group: 'pages', run: openFinancePage },
      { id: 'page-settings', label: t('sidebar.settings'), group: 'pages', run: openSettings },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t],
  );

  const convItems: PaletteItem[] = useMemo(
    () =>
      conversations.map((c) => ({
        id: `conv-${c.id}`,
        label: c.title && c.title.trim().length > 0 ? c.title : t('artifact.unnamed'),
        group: 'conversations' as const,
        run: () => {
          goHome();
          void selectConversation(c.id);
        },
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [conversations, t],
  );

  const q = query.trim().toLowerCase();
  const items = useMemo(() => {
    const all = [...pages, ...convItems];
    return q ? all.filter((it) => it.label.toLowerCase().includes(q)) : all;
  }, [pages, convItems, q]);

  // 打开时：清空搜索、聚焦输入框；索引归零
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActive(0);
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [open]);

  // 结果变化后把 active 夹回范围内
  useEffect(() => {
    if (active > items.length - 1) setActive(items.length > 0 ? items.length - 1 : 0);
  }, [items.length, active]);

  if (!open) return null;

  const runItem = (item: PaletteItem | undefined): void => {
    if (!item) return;
    onClose();
    item.run();
  };

  return (
    <div
      className="cmdk-backdrop"
      data-testid="command-palette"
      role="dialog"
      aria-modal="true"
      aria-label={t('palette.placeholder')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="cmdk">
        <div className="cmdk__search">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.6" fill="none" strokeWidth="1.4" className="svg-stroke-current" />
            <line x1="10.5" y1="10.5" x2="14" y2="14" strokeWidth="1.4" strokeLinecap="round" className="svg-stroke-current" />
          </svg>
          <input
            ref={inputRef}
            className="cmdk__input"
            data-testid="cmd-search-input"
            value={query}
            placeholder={t('palette.placeholder')}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((i) => (items.length === 0 ? 0 : (i + 1) % items.length));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((i) => (items.length === 0 ? 0 : (i - 1 + items.length) % items.length));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                runItem(items[active]);
              }
            }}
          />
          <kbd className="cmdk__kbd">Esc</kbd>
        </div>
        <div className="cmdk__list" data-testid="cmd-list">
          {items.length === 0 ? (
            <div className="cmdk__empty">{t('palette.empty')}</div>
          ) : (
            items.map((item, i) => {
              const prev = items[i - 1];
              const showGroup = !prev || prev.group !== item.group;
              return (
                <div key={item.id}>
                  {showGroup ? (
                    <div className="cmdk__group">
                      {item.group === 'pages' ? t('palette.group.pages') : t('palette.group.conversations')}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    className={`cmdk__item${i === active ? ' cmdk__item--active' : ''}`}
                    data-testid={`cmd-item-${item.id}`}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => runItem(item)}
                  >
                    <span className="cmdk__item-icon" aria-hidden="true">
                      {item.group === 'pages' ? <PageIcon /> : <ChatIcon />}
                    </span>
                    <span className="truncate">{item.label}</span>
                  </button>
                </div>
              );
            })
          )}
        </div>
        <div className="cmdk__foot">{t('palette.hint')}</div>
      </div>
    </div>
  );
}
