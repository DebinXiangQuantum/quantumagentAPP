/**
 * FinancePage.tsx —— 「量子金融」功能页（v1.29 / v1.30 / v1.32）。
 *
 * 背景：把独立的量子金融平台（qFinanceCode）合并进本平台，作为左侧导航的一个功能。
 * 职责：在主区用 iframe 嵌入量子金融平台（默认同源 /quantumFinance/，由后端代理）。
 *      v1.30：进入前用平台登录态向后端换取量子金融会话并写入 localStorage，
 *      iframe 打开即已登录（登录与平台合并，无需二次登录）。
 *      v1.32：统一 UI —— 同源注入样式隐藏量子金融自带的顶栏（品牌/导航/语言/用户区），
 *      去掉本页自身的标题栏与「在新窗口打开」按钮；量子金融各子页面改由左侧导航的
 *      组内子项切换（iframe src 指向 /quantumFinance<path>）。
 * Props 契约：无 props。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslate } from '../../i18n';
import { getApi } from '../../api';
import { applyFinanceSession, clearFinanceSession } from '../../api/financeAuth';
import { useUiStore } from '../../store/uiStore';
import { DEFAULT_FINANCE_URL, financeUrlFor } from './financeRoutes';

export { DEFAULT_FINANCE_URL };

/**
 * 隐藏量子金融自带顶栏并把主内容撑满 iframe（同源注入，路由切换后仍生效）。
 * v1.37：量子金融各子页面按「上方有 72px/64px 顶栏」写死视口高度
 * （calc(100vh - 72px)），顶栏隐藏后底部会空出一截；这里用 !important 覆盖为
 * 100vh（后端代理也已改写其 CSS，这里兜底浏览器缓存的旧 CSS）。
 */
const FRAME_STYLE_ID = 'qap-finance-embed-style';
const FRAME_CSS = [
  '.top-bar{display:none !important}',
  '.main-content{height:100vh !important}',
  '.quantum-code-page{height:100vh !important;max-height:100vh !important}',
  [
    '.financial-programming-page',
    '.quantum-benchmark-page',
    '.quantum-chips-page',
    '.stock-data-import-page',
    '.portfolio-optimization-page',
    '.quantum-finance-page',
    '.defi-management-page',
    '.dimensionality-reduction-page',
    '.index-tracking-page',
    '.volume-reversal-page',
    '.icbc-ffmbm-demo-page',
  ].join(',') + '{min-height:100vh !important}',
].join('');

function injectFrameStyle(frame: HTMLIFrameElement | null): void {
  try {
    const doc = frame?.contentDocument;
    if (!doc || !doc.head || doc.getElementById(FRAME_STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = FRAME_STYLE_ID;
    style.textContent = FRAME_CSS;
    doc.head.appendChild(style);
  } catch {
    /* 跨域（VITE_QFINANCE_URL 指向外部）时无法注入，忽略 */
  }
}

export function FinancePage(): JSX.Element {
  const t = useTranslate();
  const envUrl = (import.meta.env.VITE_QFINANCE_URL as string | undefined)?.trim();
  const base = envUrl || DEFAULT_FINANCE_URL;
  const financePath = useUiStore((s) => s.financePath);
  const [initialSrc] = useState(() => financeUrlFor(base, financePath));
  const [ready, setReady] = useState(false);
  const frameRef = useRef<HTMLIFrameElement>(null);

  /** 用当前平台登录态换取量子金融会话并写入 localStorage（成功返回令牌）。 */
  const syncSession = useCallback(async (): Promise<string | null> => {
    try {
      const session = await getApi().financeSession();
      if (session?.token) {
        applyFinanceSession(session);
        return session.token;
      }
    } catch {
      clearFinanceSession();
    }
    return null;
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

  // 左侧导航的量子金融子项切换 → 改变 iframe 地址（同源 SPA 直接重载到目标路由）
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const target = financeUrlFor(base, financePath);
    if (frame.getAttribute('src') !== target) frame.src = target;
  }, [financePath, base]);

  /** 最近一次为失效令牌重试用的 token（避免重复重挂造成死循环）。 */
  const retryTokenRef = useRef<string | null>(null);

  /**
   * iframe 载入后：注入隐藏顶栏的样式；若量子金融令牌失效被重定向到其登录页
   * （/quantumFinance/login），重新换取会话并重载一次 iframe。
   */
  const handleFrameLoad = (): void => {
    injectFrameStyle(frameRef.current);
    try {
      const path = frameRef.current?.contentWindow?.location.pathname ?? '';
      if (!path.startsWith('/quantumFinance/login')) return;
      void syncSession().then((token) => {
        if (!token || token === retryTokenRef.current) return;
        retryTokenRef.current = token;
        if (frameRef.current) frameRef.current.src = financeUrlFor(base, financePath);
      });
    } catch {
      /* 跨域（VITE_QFINANCE_URL 指向外部）时无法检查，忽略 */
    }
  };

  return (
    <section className="finance-page" data-testid="finance-page" aria-label={t('finance.title')}>
      <div className="finance-page__frame-wrap">
        {ready && (
          <iframe
            ref={frameRef}
            className="finance-page__frame"
            data-testid="finance-frame"
            src={initialSrc}
            title={t('finance.title')}
            allow="clipboard-read; clipboard-write"
            onLoad={handleFrameLoad}
          />
        )}
      </div>
    </section>
  );
}
