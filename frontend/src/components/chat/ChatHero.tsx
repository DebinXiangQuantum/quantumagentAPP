/**
 * ChatHero.tsx —— 对话主区引导页（v1.23 LangSmith 风格空态）。
 *
 * 职责：无激活会话时，在对话区中央给出引导——图标徽标 + 标题 + 副标题 +
 * 两张入口卡片（开始新对话 / 打开分子画板）；对应 LangSmith 的
 * 「How do you want to start?」空态。
 * Props 契约：
 *  - onNewChat: 点击「开始新对话」→ 调 appStore.createConversation()
 *  - onOpenStudio: 点击「打开分子画板」→ 跳 #/molecule-studio
 */
import { useTranslate } from '../../i18n';

/** 四角星徽标（引导页图标）。 */
function SparkIcon(): JSX.Element {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 3l2.4 6.2L20.6 12l-6.2 2.8L12 21l-2.4-6.2L3.4 12l6.2-2.8z"
        className="svg-fill-current"
      />
      <path d="M19 3.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" className="svg-fill-current" />
    </svg>
  );
}

export function ChatHero(props: { onNewChat: () => void; onOpenStudio: () => void }): JSX.Element {
  const t = useTranslate();
  return (
    <div className="chat-hero" data-testid="chat-hero">
      <span className="chat-hero__icon" aria-hidden="true">
        <SparkIcon />
      </span>
      <h1 className="chat-hero__title">{t('hero.title')}</h1>
      <p className="chat-hero__hint">{t('hero.hint')}</p>
      <div className="chat-hero__cards">
        <button
          type="button"
          className="chat-hero__card"
          data-testid="hero-new-chat"
          onClick={props.onNewChat}
        >
          <span className="chat-hero__card-icon" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 20 20">
              <path
                d="M4 5.5A2.5 2.5 0 0 1 6.5 3h7A2.5 2.5 0 0 1 16 5.5v5A2.5 2.5 0 0 1 13.5 13H9l-3.6 2.8V13H6.5A2.5 2.5 0 0 1 4 10.5z"
                fill="none"
                strokeWidth="1.5"
                strokeLinejoin="round"
                className="svg-stroke-current"
              />
            </svg>
          </span>
          <span className="chat-hero__card-body">
            <span className="chat-hero__card-title">{t('hero.newChat.title')}</span>
            <span className="chat-hero__card-desc">{t('hero.newChat.desc')}</span>
          </span>
          <span className="chat-hero__card-arrow" aria-hidden="true">→</span>
        </button>
        <button
          type="button"
          className="chat-hero__card"
          data-testid="hero-open-studio"
          onClick={props.onOpenStudio}
        >
          <span className="chat-hero__card-icon" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 20 20">
              <circle cx="5" cy="5.5" r="2" className="svg-fill-current" />
              <circle cx="15" cy="5.5" r="2" fill="none" strokeWidth="1.4" className="svg-stroke-current" />
              <circle cx="10" cy="15" r="2" fill="none" strokeWidth="1.4" className="svg-stroke-current" />
              <line x1="6.4" y1="6.9" x2="8.7" y2="13.2" strokeWidth="1.4" className="svg-stroke-current" />
              <line x1="13.6" y1="6.9" x2="11.3" y2="13.2" strokeWidth="1.4" className="svg-stroke-current" />
            </svg>
          </span>
          <span className="chat-hero__card-body">
            <span className="chat-hero__card-title">{t('hero.studio.title')}</span>
            <span className="chat-hero__card-desc">{t('hero.studio.desc')}</span>
          </span>
          <span className="chat-hero__card-arrow" aria-hidden="true">→</span>
        </button>
      </div>
    </div>
  );
}
