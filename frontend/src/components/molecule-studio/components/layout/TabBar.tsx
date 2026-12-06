import { useRef, type KeyboardEvent } from 'react';
import { t, type MessageKey } from '../../i18n';
import { useAppStore, type TabId } from '../../store/appStore';

export const TABS: ReadonlyArray<{ id: TabId; label: MessageKey }> = [
  { id: 'board', label: 'tabs.board' },
  { id: 'qcl', label: 'tabs.qcl' },
  { id: 'upload', label: 'tabs.upload' },
];

/** 三个标签：支持方向键 / Home / End 切换（WAI-ARIA Tabs 模式）。 */
export function TabBar() {
  const active = useAppStore((s) => s.activeTab);
  const setActive = useAppStore((s) => s.setActiveTab);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  const move = (to: number) => {
    const next = (to + TABS.length) % TABS.length;
    setActive(TABS[next].id);
    refs.current[next]?.focus();
  };

  const onKeyDown = (e: KeyboardEvent, i: number) => {
    if (e.key === 'ArrowRight') move(i + 1);
    else if (e.key === 'ArrowLeft') move(i - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(TABS.length - 1);
    else return;
    e.preventDefault();
  };

  return (
    <nav className="tabbar">
      <div className="tablist" role="tablist" aria-label={t('tabs.label')}>
        {TABS.map((tab, i) => (
          <button
            key={tab.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            id={`tab-${tab.id}`}
            type="button"
            role="tab"
            className="tab"
            aria-selected={active === tab.id}
            aria-controls={`panel-${tab.id}`}
            tabIndex={active === tab.id ? 0 : -1}
            onClick={() => setActive(tab.id)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            <span className="tab-index">{i + 1}</span>
            {t(tab.label)}
          </button>
        ))}
      </div>
    </nav>
  );
}
