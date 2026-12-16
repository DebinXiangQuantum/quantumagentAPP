/**
 * FinancePage.tsx —— 「量子金融」功能页（v1.29 / v1.30）。
 *
 * 背景：把独立的量子金融平台（qFinanceCode）合并进本平台，作为左侧导航的一个功能。
 * 职责：在主区用 iframe 嵌入量子金融平台（默认同源 /quantumFinance/，由后端代理），
 *      顶部提供标题 / 说明 /「在新窗口打开」；URL 可用 VITE_QFINANCE_URL 覆盖。
 *      v1.30：进入前用平台登录态向后端换取量子金融会话并写入 localStorage，
 *      iframe 打开即已登录（登录与平台合并，无需二次登录）；量子金融令牌失效
 *      被重定向到其登录页时自动重新换取并重挂 iframe。
 * Props 契约：无 props。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslate } from '../../i18n';
import { getApi } from '../../api';
import { applyFinanceSession, clearFinanceSession } from '../../api/financeAuth';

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
  const [ready, setReady] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const tokenRef = useRef<string | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);

  /** 用当前平台登录态换取量子金融会话并写入 localStorage（失败则清空）。 */
  const syncSession = useCallback(async (): Promise<boolean> => {
    try {
      const session = await getApi().financeSession();
      if (session?.token) {
        applyFinanceSession(session);
        tokenRef.current = session.token;
        return true;
      }
    } catch {
      clearFinanceSession();
    }
    return false;
  }, []);

  useEffect(() => {
    let alive = true;
    void syncSession().finally(() => {
      if (alive) setReady(true);
    });
    return () => {
      alive = false;
    };
  }, [syncSession]);

  /** 量子金融令牌失效会跳到 /quantumFinance/login：重新换取后重挂 iframe。 */
  const handleFrameLoad = (): void => {
    try {
      const path = frameRef.current?.contentWindow?.location.pathname ?? '';
      if (!path.startsWith('/quantumFinance/login')) return;
      const prev = tokenRef.current;
      void syncSession().then((ok) => {
        if (ok && tokenRef.current !== prev) setFrameKey((k) => k + 1);
      });
    } catch {
      /* 跨域（VITE_QFINANCE_URL 指向外部）时无法检查，忽略 */
    }
  };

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
        {ready && (
          <iframe
            key={frameKey}
            ref={frameRef}
            className="finance-page__frame"
            data-testid="finance-frame"
            src={url}
            title={t('finance.title')}
            allow="clipboard-read; clipboard-write"
            onLoad={handleFrameLoad}
          />
        )}
      </div>
    </section>
  );
}
