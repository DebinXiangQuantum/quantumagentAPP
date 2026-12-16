/**
 * financeAuth.ts —— 量子金融登录态注入（v1.30）。
 *
 * 量子金融前端（qFinanceCode）从 localStorage 读两处登录态：
 *  - ``token``：JWT，axios 请求拦截器作为 ``Authorization: Bearer`` 附带；
 *  - ``user-storage``：zustand persist 的 userInfo/token。
 * 本平台用同源代理嵌入量子金融，二者同源 → 直接读写同一份 localStorage。
 * 后端 ``POST /api/v1/finance/session`` 用当前平台登录用户换取（必要时自动
 * 开通）上游账号会话后由这里写入，iframe 打开即已登录，无需二次登录。
 */
import type { FinanceSession } from './client';

/** 量子金融前端读取的令牌键（其 api/request.js）。 */
export const FINANCE_TOKEN_KEY = 'token';
/** 量子金融 zustand persist（useUserStore，name: 'user-storage'）。 */
export const FINANCE_USER_STORAGE_KEY = 'user-storage';

/** 把平台换取的量子金融会话写入 localStorage。 */
export function applyFinanceSession(session: FinanceSession): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(FINANCE_TOKEN_KEY, session.token);
    localStorage.setItem(
      FINANCE_USER_STORAGE_KEY,
      JSON.stringify({
        state: { userInfo: session.user, token: session.token },
        version: 0,
      }),
    );
  } catch {
    /* 存储受限时忽略（iframe 会退回量子金融登录页） */
  }
}

/** 清空量子金融登录态（退出登录 / 换账号时调用，避免残留他人会话）。 */
export function clearFinanceSession(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(FINANCE_TOKEN_KEY);
    localStorage.removeItem(FINANCE_USER_STORAGE_KEY);
  } catch {
    /* 同上 */
  }
}
