import { t } from '../../i18n';
import { useUiStore } from '../../../../store/uiStore';
import type { ThemeName } from '../../styles/tokens';
import { LeafIcon, MoonIcon, SunIcon } from '../common/icons';
import { Segmented } from '../common/Segmented';

export function TopBar() {
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-name">{t('app.name')}</span>
        <span className="brand-note">（{t('app.nameNote')}）</span>
        <span className="badge">{t('app.stage')}</span>
      </div>
      <Segmented<ThemeName>
        label={t('theme.label')}
        value={theme}
        onChange={setTheme}
        options={[
          { value: 'dark', label: <><MoonIcon size={14} />{t('theme.dark')}</> },
          { value: 'light', label: <><SunIcon size={14} />{t('theme.light')}</> },
          { value: 'sepia', label: <><LeafIcon size={14} />{t('theme.sepia')}</> },
        ]}
      />
    </header>
  );
}
