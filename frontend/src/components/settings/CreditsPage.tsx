/**
 * CreditsPage.tsx —— 用户「我的积分」子页面（v1.15）。
 *
 * 职责：给所有登录用户一个独立、随时可打开的页面，查看：
 *  - 剩余积分（余额）与全局积分使用倍率；
 *  - 各类计费单价（已按倍率折算的实际生效价）；
 *  - 积分使用情况（最近消费/充值账本）。
 * admin 额外可见「全部租户余额总览 / 充值 / 调倍率」由 CreditsSection 内部渲染。
 * 入口：顶栏「积分」按钮（uiStore.openCredits），不依赖侧栏设置是否可达。
 */
import { useUiStore } from '../../store/uiStore';
import { useAppStore } from '../../store/appStore';
import { useTranslate } from '../../i18n';
import { parseTenantRole } from '../../types/domain';
import { CreditsSection } from './CreditsSection';

export function CreditsPage(): JSX.Element {
  const t = useTranslate();
  const closeCredits = useUiStore((s) => s.closeCredits);
  const tenant = useAppStore((s) => s.tenant);
  const isAdmin = parseTenantRole(tenant?.role) === 'admin';

  return (
    <section className="settings-page" data-testid="credits-page" aria-label={t('credits.page.title')}>
      <div className="settings-page__inner">
        <header className="settings-page__header">
          <h2 className="settings-page__title">{t('credits.page.title')}</h2>
          <button
            type="button"
            className="btn btn--sm"
            onClick={closeCredits}
            aria-label={t('credits.page.back')}
            data-testid="close-credits"
          >
            ✕ {t('credits.page.back')}
          </button>
        </header>
        <CreditsSection admin={isAdmin} />
      </div>
    </section>
  );
}
