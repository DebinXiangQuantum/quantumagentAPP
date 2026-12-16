/**
 * financeRoutes.ts —— 量子金融子页面路由表（v1.32）。
 *
 * 量子金融平台自带的顶栏（品牌区 + 6 个功能入口 + 语言/用户区）在本平台里被隐藏
 * （iframe 同源注入样式），改为在左侧导航「量子金融」下用组内子项切换。
 * path 是量子金融 basename（/quantumFinance）之后的路径。
 */
export interface FinanceRoute {
  /** i18n key 后缀（finance.nav.<key>）。 */
  key: string;
  /** 量子金融前端路由路径（以 / 开头）。 */
  path: string;
}

export const FINANCE_ROUTES: readonly FinanceRoute[] = [
  // v1.39：「首页」并入「量子金融」主条目（点「量子金融」即回 /home），子导航不再重复首页
  { key: 'quantumCircuit', path: '/QuantumCode' },
  { key: 'financialProgramming', path: '/financial-programming' },
  { key: 'quantumChips', path: '/quantum-chips' },
  { key: 'realMachineConfig', path: '/real-machine-config' },
  { key: 'quantumBenchmark', path: '/QuantumBenchmark' },
  { key: 'stockDataImport', path: '/stock-data-import' },
];

/**
 * 默认走同源代理（后端 qap.api.finance_proxy 转发到 janusq.zju.edu.cn）。
 * 既避开浏览器对校内私有地址的 Local Network Access 拦截，也免去跨域问题；
 * 需要直连时可用 VITE_QFINANCE_URL 覆盖。
 */
export const DEFAULT_FINANCE_URL = '/quantumFinance/';

/** 把基地址与子路径拼成 iframe 地址（基地址去尾斜杠，path 以 / 开头）。 */
export function financeUrlFor(base: string, path: string): string {
  return base.replace(/\/+$/, '') + path;
}
