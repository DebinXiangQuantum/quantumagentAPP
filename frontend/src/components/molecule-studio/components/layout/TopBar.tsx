import { useState } from 'react';
import type { ReactNode } from 'react';
import { t } from '../../i18n';
import { useUiStore } from '../../../../store/uiStore';
import { useAppStore as useStudioStore } from '../../store/appStore';
import { useAppStore as useChatStore } from '../../../../store/appStore';
import { buildStudioMessage } from '../../utils/handoffMessage';
import type { ThemeName } from '../../styles/tokens';
import { LeafIcon, MoonIcon, SunIcon } from '../common/icons';
import { Segmented } from '../common/Segmented';

/** 主区已有平台标题和主题开关时，仅展示上传、下载与 Agent 操作。 */
export function TopBar({
  embedded = false,
  actions,
  blocked = false,
}: {
  embedded?: boolean;
  actions?: ReactNode;
  blocked?: boolean;
}) {
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  const current = useStudioStore((s) => s.current);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const backToPlatform = () => {
    window.location.hash = '';
  };

  const sendToChat = async () => {
    const message = current ? buildStudioMessage(current) : null;
    if (!message) return;
    setError(null);
    setSending(true);
    try {
      await useChatStore.getState().sendMessage(message);
      if (useChatStore.getState().sendError) throw new Error(useChatStore.getState().sendError!);
      backToPlatform();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <header className={`topbar${embedded ? ' topbar--embedded' : ''}`}>
      {!embedded && (
        <div className="topbar-left">
          <button
            type="button"
            className="studio-btn studio-back"
            onClick={backToPlatform}
            data-testid="studio-back-to-platform"
          >
            ← {t('topbar.backToPlatform')}
          </button>
          <div className="brand">
            <span className="brand-name">{t('app.name')}</span>
          </div>
        </div>
      )}
      <div className="studio-actions">
        {actions}
        {error ? (
          <span className="studio-actions__error" role="alert">
            {error}
          </span>
        ) : null}
        <button
          type="button"
          className="studio-btn studio-btn--primary"
          onClick={() => void sendToChat()}
          disabled={!current || sending || blocked}
          title={t('topbar.sendHint')}
          data-testid="studio-send-to-chat"
        >
          {sending ? t('topbar.sending') : t('topbar.sendToChat')}
        </button>
      </div>
      {!embedded && (
        <Segmented<ThemeName>
          label={t('theme.label')}
          value={theme}
          onChange={setTheme}
          options={[
            {
              value: 'dark',
              label: (
                <>
                  <MoonIcon size={14} />
                  {t('theme.dark')}
                </>
              ),
            },
            {
              value: 'light',
              label: (
                <>
                  <SunIcon size={14} />
                  {t('theme.light')}
                </>
              ),
            },
            {
              value: 'sepia',
              label: (
                <>
                  <LeafIcon size={14} />
                  {t('theme.sepia')}
                </>
              ),
            },
          ]}
        />
      )}
    </header>
  );
}
