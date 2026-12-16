/**
 * FinancePage.tsx —— 「量子金融」功能页（v1.29 / v1.30 / v1.32 / v1.38）。
 *
 * 背景：把独立的量子金融平台（qFinanceCode）合并进本平台，作为左侧导航的一个功能。
 * 职责：在主区用 iframe 嵌入量子金融平台（默认同源 /quantumFinance/，由后端代理）。
 *      v1.30：进入前用平台登录态向后端换取量子金融会话并写入 localStorage，
 *      iframe 打开即已登录（登录与平台合并，无需二次登录）。
 *      v1.32：统一 UI —— 同源注入样式隐藏量子金融自带的顶栏（品牌/导航/语言/用户区），
 *      去掉本页自身的标题栏与「在新窗口打开」按钮；量子金融各子页面改由左侧导航的
 *      组内子项切换（iframe src 指向 /quantumFinance<path>）。
 *      v1.38：真机配置页补 min-height:100vh（原先只写 min-height:100% 撑不满 iframe）；
 *      量子芯片页改版：筛选栏 +「芯片列表」横向滑块（一屏 4 张、共 2 页，左右箭头点一次
 *      翻一页、页码指示、滚动吸附）通栏置顶，参数详情铺满下方（原 8 张竖排撑到 2000px）。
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
export const FRAME_STYLE_ID = 'qap-finance-embed-style';
export const FRAME_CSS = [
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
    '.real-machine-config-page',
  ].join(',') + '{min-height:100vh !important}',
  // v1.38：量子芯片页改版 —— 筛选栏 + 「芯片列表」横向滑块通栏置顶，参数详情铺满下方
  //（原先 8 张芯片卡竖排把页面拉到 2000px 高，右侧/下方大片空白）
  '.quantum-chips-page .qchip-workbench{display:grid !important;grid-template-columns:1fr !important;gap:16px !important}',
  '.quantum-chips-page .qchip-left-rail{display:contents !important}',
  '.quantum-chips-page .qchip-toolbar{grid-row:1 !important;grid-column:1 !important;display:flex !important;align-items:flex-end !important;gap:10px !important}',
  '.quantum-chips-page .qchip-toolbar .qchip-field{flex:1 1 0 !important;min-width:0 !important}',
  '.quantum-chips-page .qchip-toolbar .qchip-field.search{flex:2 1 0 !important}',
  '.quantum-chips-page .qchip-toolbar .qchip-reset-button{flex:0 0 auto !important;grid-column:auto !important;padding-inline:18px !important}',
  '.quantum-chips-page .qchip-resource-board{grid-row:2 !important;grid-column:1 !important}',
  '.quantum-chips-page .qchip-detail-shell{grid-row:3 !important;grid-column:1 !important}',
  '.qchip-card-grid.qap-chip-slider{display:flex !important;flex-direction:row !important;flex-wrap:nowrap !important;gap:10px !important;overflow-x:auto !important;overflow-y:hidden !important;scroll-snap-type:x mandatory !important;scroll-behavior:smooth !important;min-height:0 !important;padding-bottom:2px !important;-ms-overflow-style:none;scrollbar-width:none}',
  '.qchip-card-grid.qap-chip-slider::-webkit-scrollbar{display:none}',
  '.qchip-card-grid.qap-chip-slider>*{flex:0 0 calc((100% - 30px)/4) !important;width:auto !important;min-width:0 !important;scroll-snap-align:start !important}',
  '@media (max-width:1000px){.quantum-chips-page .qchip-card-grid.qap-chip-slider>*{flex-basis:calc((100% - 10px)/2) !important}}',
  '@media (max-width:640px){.quantum-chips-page .qchip-card-grid.qap-chip-slider>*{flex-basis:100% !important}}',
  '.qap-chip-slider-nav{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:6px 0 2px}',
  '.qap-chip-slider-btn{width:28px;height:28px;display:grid;place-items:center;padding:0;border:1px solid #cad7e5;border-radius:8px;background:#fff;color:#003f88;font-size:16px;line-height:1;cursor:pointer}',
  '.qap-chip-slider-btn:hover:not(:disabled){border-color:#003f88;background:#f5f9ff}',
  '.qap-chip-slider-btn:disabled{opacity:.35;cursor:default}',
  '.qap-chip-slider-ind{color:#5a6675;font-size:12px;font-weight:600;font-variant-numeric:tabular-nums}',
].join('');

const CHIP_SLIDER_CLASS = 'qap-chip-slider';
const CHIP_NAV_CLASS = 'qap-chip-slider-nav';

/** 滑块分页信息：一屏几张卡、共几页、当前第几页（无布局时退化为 1 卡/页）。 */
function chipSliderPaging(grid: HTMLElement): { page: number; pages: number } {
  const total = grid.children.length;
  if (!total) return { page: 0, pages: 0 };
  const card = grid.firstElementChild as HTMLElement | null;
  const cardW = card ? card.getBoundingClientRect().width : 0;
  const gap = 10;
  const perView =
    grid.clientWidth > 0 && cardW > 0
      ? Math.max(1, Math.round((grid.clientWidth + gap) / (cardW + gap)))
      : 1;
  const pages = Math.max(1, Math.ceil(total / perView));
  const page = Math.min(pages, Math.round(grid.scrollLeft / Math.max(1, grid.clientWidth)) + 1);
  return { page, pages };
}

/** 更新滑块页码指示与箭头可用态（不写等值文本，避免 MutationObserver 自触发）。 */
function updateChipSliderNav(grid: HTMLElement, nav: HTMLElement): void {
  const ind = nav.querySelector<HTMLElement>('.qap-chip-slider-ind');
  if (!ind) return;
  const { page, pages } = chipSliderPaging(grid);
  const text = pages ? `${page} / ${pages}` : '';
  if (ind.textContent !== text) ind.textContent = text;
  const prev = nav.querySelector<HTMLButtonElement>('[data-dir="-1"]');
  const next = nav.querySelector<HTMLButtonElement>('[data-dir="1"]');
  if (prev) prev.disabled = page <= 1;
  if (next) next.disabled = page >= pages;
}

/** 把量子芯片「芯片列表」增强为轮播滑块（同源 iframe 文档内调用）。 */
export function enhanceChipsSlider(doc: Document): void {
  const grid = doc.querySelector<HTMLElement>('.qchip-card-grid');
  if (!grid) return;
  if (!grid.classList.contains(CHIP_SLIDER_CLASS)) grid.classList.add(CHIP_SLIDER_CLASS);
  const board = grid.parentElement;
  if (!board) return;
  let nav = board.querySelector<HTMLElement>(`.${CHIP_NAV_CLASS}`);
  if (!nav) {
    nav = doc.createElement('div');
    nav.className = CHIP_NAV_CLASS;
    const makeBtn = (dir: number, label: string, glyph: string): HTMLButtonElement => {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'qap-chip-slider-btn';
      btn.dataset.dir = String(dir);
      btn.setAttribute('aria-label', label);
      btn.textContent = glyph;
      return btn;
    };
    const prev = makeBtn(-1, '上一个芯片', '‹');
    const next = makeBtn(1, '下一个芯片', '›');
    const ind = doc.createElement('span');
    ind.className = 'qap-chip-slider-ind';
    const step = (dir: number): void => {
      const delta = Math.max(1, grid.clientWidth) * dir;
      if (typeof grid.scrollBy === 'function') grid.scrollBy({ left: delta, behavior: 'smooth' });
      else grid.scrollLeft += delta;
    };
    prev.addEventListener('click', () => step(-1));
    next.addEventListener('click', () => step(1));
    nav.append(prev, ind, next);
    board.insertBefore(nav, grid);
    const holder = nav;
    grid.addEventListener('scroll', () => updateChipSliderNav(grid, holder));
  }
  updateChipSliderNav(grid, nav);
}

/** 已安装 DOM 增强的文档（同一 iframe 文档只装一次，配合 MutationObserver 兜 Re-render）。 */
const chipEnhancerDocs = new WeakSet<Document>();

/** 安装量子芯片滑块增强：首屏执行 + 监听 DOM 变更（路由懒加载 / 筛选重渲染后仍生效）。 */
function installChipsEnhancer(doc: Document): void {
  if (chipEnhancerDocs.has(doc)) return;
  chipEnhancerDocs.add(doc);
  enhanceChipsSlider(doc);
  try {
    const win = doc.defaultView;
    const MO = win?.MutationObserver ?? MutationObserver;
    const raf = win?.requestAnimationFrame?.bind(win) ?? ((cb: FrameRequestCallback) => setTimeout(cb, 0));
    let scheduled = false;
    const mo = new MO(() => {
      if (scheduled) return;
      scheduled = true;
      raf(() => {
        scheduled = false;
        enhanceChipsSlider(doc);
      });
    });
    mo.observe(doc.body, { childList: true, subtree: true });
  } catch {
    /* 跨域时无法监听，忽略 */
  }
}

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
      const doc = frameRef.current?.contentDocument;
      if (doc) installChipsEnhancer(doc);
    } catch {
      /* 跨域（VITE_QFINANCE_URL 指向外部）时无法增强，忽略 */
    }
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
