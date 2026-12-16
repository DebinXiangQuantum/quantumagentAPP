/**
 * FinancePage.tsx —— 「量子金融」功能页（v1.29）。
 *
 * 背景：把独立的量子金融平台（qFinanceCode）合并进本平台，作为左侧导航的一个功能。
 * 职责：在主区用 iframe 嵌入量子金融平台（默认同源 /quantumFinance/，由后端代理），
 *      顶部提供标题 / 说明 /「在新窗口打开」；URL 可用 VITE_QFINANCE_URL 覆盖。
 * Props 契约：无 props。
 */
import { useTranslate } from '../../i18n';

/**
 * 默认走同源代理（后端 qap.api.finance_proxy 转发到 janusq.zju.edu.cn）。
 * 既避开浏览器对校内私有地址的 Local Network Access 拦截，也免去跨域问题；
 * 需要直连时可用 VITE_QFINANCE_URL 覆盖。
 */
export const DEFAULT_FINANCE_URL = '/quantumFinance/';

export function FinancePage(): JSX.Element {
  const t = useTranslate();
  const envUrl = (import.meta.env.VITE_QFINANCE_URL as string | undefined)?.trim();
  const url = envUrl || DEFAULT_FINANCE_URL;

  return (
    <section className="finance-page" data-testid="finance-page" aria-label={t('finance.title')}>
      <header className="finance-page__header">
        <div className="finance-page__heading">
          <h2 className="finance-page__title">{t('finance.title')}</h2>
          <p className="finance-page__subtitle">{t('finance.subtitle')}</p>
        </div>
        <a
          className="btn btn--sm finance-page__open"
          href={url}
          target="_blank"
          rel="noreferrer noopener"
          data-testid="finance-open-new"
        >
          {t('finance.openInNewWindow')}
        </a>
      </header>
      <div className="finance-page__frame-wrap">
        <iframe
          className="finance-page__frame"
          data-testid="finance-frame"
          src={url}
          title={t('finance.title')}
          allow="clipboard-read; clipboard-write"
        />
      </div>
    </section>
  );
}
