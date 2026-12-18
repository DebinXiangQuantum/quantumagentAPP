/**
 * HomePage.tsx —— 平台主页（v1.75）。
 *
 * 职责：点击侧栏产品名进入的简洁入口页，以功能卡片/按钮展示平台主要功能
 * （对话 / 分子画板 / 分子轨迹 / 积分与倍率 / 硬件拓扑 / 任务 DAG / 量子金融 / 设置）。
 * 交互：每张卡片点击调用 uiStore 对应的 open* action 直接进入该页面。
 * Props 契约：无 props（状态来自 uiStore / authStore）。
 */
import { useEffect } from 'react';
import { useUiStore } from '../../store/uiStore';
import { useAuthStore } from '../../store/authStore';
import { useTranslate } from '../../i18n';

interface HomeEntry {
  id: string;
  titleKey: string;
  icon: JSX.Element;
  tone: string;
  run: () => void;
}

function ChatIcon(): JSX.Element {
  return (
    <svg width="20" height="20" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3.6 3.4h8.8a1.5 1.5 0 0 1 1.5 1.5v4.4a1.5 1.5 0 0 1-1.5 1.5H7L4.2 13v-2.2H3.6a1.5 1.5 0 0 1-1.5-1.5V4.9a1.5 1.5 0 0 1 1.5-1.5z"
        fill="none"
        strokeWidth="1.4"
        strokeLinejoin="round"
        className="svg-stroke-current"
      />
    </svg>
  );
}

function StudioIcon(): JSX.Element {
  return (
    <svg width="20" height="20" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="4" cy="4.5" r="1.7" className="svg-fill-current" />
      <circle cx="12" cy="4.5" r="1.7" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
      <circle cx="8" cy="12" r="1.7" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
      <line x1="5.2" y1="5.6" x2="6.9" y2="10.6" strokeWidth="1.3" className="svg-stroke-current" />
      <line x1="10.8" y1="5.6" x2="9.1" y2="10.6" strokeWidth="1.3" className="svg-stroke-current" />
    </svg>
  );
}

function TrajIcon(): JSX.Element {
  return (
    <svg width="20" height="20" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="3" cy="4" r="1.5" className="svg-fill-current" />
      <circle cx="3" cy="8" r="1.5" className="svg-fill-current" />
      <circle cx="3" cy="12" r="1.5" className="svg-fill-current" />
      <rect x="6" y="3.25" width="9" height="1.5" className="svg-fill-current" />
      <rect x="6" y="7.25" width="9" height="1.5" className="svg-fill-current" />
      <rect x="6" y="11.25" width="9" height="1.5" className="svg-fill-current" />
    </svg>
  );
}

function CreditsIcon(): JSX.Element {
  return (
    <svg width="20" height="20" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" fill="none" strokeWidth="1.4" className="svg-stroke-current" />
      <path
        d="M8 4.5v7M6 6.2h3a1.3 1.3 0 0 1 0 2.6H7a1.3 1.3 0 0 0 0 2.6h3"
        fill="none"
        strokeWidth="1.2"
        strokeLinecap="round"
        className="svg-stroke-current"
      />
    </svg>
  );
}

function HardwareIcon(): JSX.Element {
  return (
    <svg width="20" height="20" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2" y="2" width="5" height="4" rx="1" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
      <rect x="9" y="10" width="5" height="4" rx="1" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
      <line x1="4.5" y1="6" x2="4.5" y2="12" strokeWidth="1.2" className="svg-stroke-current" />
      <line x1="4.5" y1="12" x2="9" y2="12" strokeWidth="1.2" className="svg-stroke-current" />
    </svg>
  );
}

function DagIcon(): JSX.Element {
  return (
    <svg width="20" height="20" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="6" y="1.8" width="4" height="3" rx="0.8" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
      <rect x="1.6" y="11" width="4" height="3" rx="0.8" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
      <rect x="10.4" y="11" width="4" height="3" rx="0.8" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
      <path d="M8 4.8v3.2M3.6 11V8h8.8v3" fill="none" strokeWidth="1.2" className="svg-stroke-current" />
    </svg>
  );
}

function FinanceIcon(): JSX.Element {
  return (
    <svg width="20" height="20" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2 12.5l3.6-4 2.6 2.2L14 4.5" fill="none" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="svg-stroke-current" />
      <path d="M10.4 4.5H14v3.4" fill="none" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="svg-stroke-current" />
    </svg>
  );
}

function UsageLogIcon(): JSX.Element {
  return (
    <svg width="20" height="20" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.5" y="2" width="11" height="12" rx="1.5" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
      <line x1="5" y1="5.5" x2="11" y2="5.5" strokeWidth="1.2" className="svg-stroke-current" />
      <line x1="5" y1="8" x2="11" y2="8" strokeWidth="1.2" className="svg-stroke-current" />
      <line x1="5" y1="10.5" x2="8.5" y2="10.5" strokeWidth="1.2" className="svg-stroke-current" />
    </svg>
  );
}

function SettingsIcon(): JSX.Element {
  return (
    <svg width="20" height="20" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="2.2" fill="none" strokeWidth="1.4" className="svg-stroke-current" />
      <path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1" fill="none" strokeWidth="1.4" strokeLinecap="round" className="svg-stroke-current" />
    </svg>
  );
}

export function HomePage(): JSX.Element {
  const t = useTranslate();
  const user = useAuthStore((s) => s.user);
  const closeHome = useUiStore((s) => s.closeHome);
  const openTrajectories = useUiStore((s) => s.openTrajectories);
  const openCredits = useUiStore((s) => s.openCredits);
  const openUsageLog = useUiStore((s) => s.openUsageLog);
  const openHardwarePage = useUiStore((s) => s.openHardwarePage);
  const openDagPage = useUiStore((s) => s.openDagPage);
  const openFinancePage = useUiStore((s) => s.openFinancePage);
  const openSettings = useUiStore((s) => s.openSettings);

  const entries: HomeEntry[] = [
    {
      id: 'chat',
      titleKey: 'nav.overview',
      icon: <ChatIcon />,
      tone: 'blue',
      run: closeHome,
    },
    {
      id: 'studio',
      titleKey: 'nav.studio',
      icon: <StudioIcon />,
      tone: 'teal',
      run: () => {
        closeHome();
        window.location.hash = '#/molecule-studio';
      },
    },
    {
      id: 'trajectories',
      titleKey: 'nav.trajectories',
      icon: <TrajIcon />,
      tone: 'violet',
      run: openTrajectories,
    },
    {
      id: 'credits',
      titleKey: 'nav.credits',
      icon: <CreditsIcon />,
      tone: 'amber',
      run: openCredits,
    },
    {
      id: 'usage-log',
      titleKey: 'nav.usageLog',
      icon: <UsageLogIcon />,
      tone: 'teal',
      run: openUsageLog,
    },
    {
      id: 'hardware',
      titleKey: 'inspector.tab.hardware',
      icon: <HardwareIcon />,
      tone: 'green',
      run: openHardwarePage,
    },
    {
      id: 'dag',
      titleKey: 'inspector.tab.dag',
      icon: <DagIcon />,
      tone: 'orange',
      run: openDagPage,
    },
    {
      id: 'finance',
      titleKey: 'nav.finance',
      icon: <FinanceIcon />,
      tone: 'pink',
      run: openFinancePage,
    },
    {
      id: 'settings',
      titleKey: 'sidebar.settings',
      icon: <SettingsIcon />,
      tone: 'gray',
      run: openSettings,
    },
  ];

  const name = user?.display_name || user?.username || '';

  // v1.83：进入主页立即记住落点，避免旧会话里残留的 chat 记忆把刷新拽回对话页。
  useEffect(() => {
    useUiStore.getState().openHome();
  }, []);

  return (
    <section className="home-page" data-testid="home-page" aria-label={t('home.title')}>
      <header className="home-page__header">
        {name ? (
          <>
            <h1 className="home-page__greeting">{t('home.greeting', { name })}</h1>
            <p className="home-page__subtitle">{t('home.subtitle')}</p>
          </>
        ) : (
          <h1 className="home-page__greeting">{t('home.subtitle')}</h1>
        )}
      </header>
      <div className="home-grid">
        {entries.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className={`home-card home-card--${entry.tone}`}
            data-testid={`home-card-${entry.id}`}
            onClick={entry.run}
          >
            <span className={`home-card__icon home-card__icon--${entry.tone}`} aria-hidden="true">
              {entry.icon}
            </span>
            <span className="home-card__title">{t(entry.titleKey)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
