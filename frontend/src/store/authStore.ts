/**
 * authStore.ts —— 登录态状态机（检查中 / 未登录 / 已登录）。
 *
 * 职责：恢复本地令牌、注册、登录、退出；成功后重置数据 Store，确保绝不
 * 复用上一个用户的会话列表或 SSE 订阅。令牌与用户资料持久化到 localStorage：
 * **刷新/重开页面都保持登录**；刷新时先用缓存资料即时渲染已登录态，再异步
 * 调用 /auth/me 校验——只有后端明确 401（令牌失效）才登出，网络抖动不登出。
 */
import { create } from 'zustand';
import { getApi, resetApiClient } from '../api';
import { ApiError } from '../api/client';
import {
  clearStoredAuthToken,
  getStoredAuthToken,
  getStoredAuthUser,
  setStoredAuthToken,
  setStoredAuthUser,
} from '../api/client';
import { clearFinanceSession } from '../api/financeAuth';
import type { AuthUser } from '../types/domain';
import { useAppStore } from './appStore';
import { useUiStore } from './uiStore';
import { clearStudioSession, rehydrateStudio } from '../components/molecule-studio/store/appStore';

export type AuthStatus = 'checking' | 'anonymous' | 'authenticated';

export interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  error: string | null;
  busy: boolean;
  restore: () => Promise<void>;
  login: (email: string, password: string) => Promise<boolean>;
  register: (
    email: string,
    password: string,
    displayName?: string,
    verificationCode?: string,
  ) => Promise<boolean>;
  logout: () => Promise<void>;
  clearError: () => void;
  resetForTest: () => void;
}

/** 登录成功后统一切换 API 单例与数据 Store，防止跨用户状态泄漏。 */
function adoptSession(token: string, user: AuthUser): void {
  const previous = useAuthStore.getState().user;
  clearFinanceSession(); // v1.30：换账号后不残留上一个用户的量子金融登录态
  clearStudioSession(previous?.id); // 分子画板按账号隔离，不把上一个用户的代码/结果带进新会话
  setStoredAuthToken(token);
  setStoredAuthUser(user);
  resetApiClient();
  useAppStore.getState().resetForTest();
  rehydrateStudio(user.id);
  // v1.80：登录/注册成功后的第一页固定为主页
  useUiStore.getState().openHome();
  useAuthStore.setState({ status: 'authenticated', user, error: null, busy: false });
}

/** 清除认证与用户数据（退出、令牌过期、恢复失败共用）。 */
function dropSession(): void {
  const previous = useAuthStore.getState().user;
  clearFinanceSession(); // v1.30：退出登录同步清空量子金融登录态
  clearStudioSession(previous?.id);
  clearStoredAuthToken();
  setStoredAuthUser(null);
  resetApiClient();
  useAppStore.getState().resetForTest();
  useAuthStore.setState({ status: 'anonymous', user: null, busy: false });
}

export const useAuthStore = create<AuthState>((set, get) => ({
  status: 'checking',
  user: null,
  error: null,
  busy: false,

  restore: async () => {
    if (get().status !== 'checking') return;
    const token = getStoredAuthToken();
    if (!token) {
      set({ status: 'anonymous', user: null });
      return;
    }
    // 先用缓存资料即时进入已登录态（刷新不再闪登录页 / 不因一次性网络抖动登出）。
    // v1.82：刷新恢复登录态时恢复刷新前的页面，而不是强制回主页或对话页。
    const cached = getStoredAuthUser();
    if (cached) {
      useUiStore.getState().restoreLastPage();
      set({ status: 'authenticated', user: cached, error: null });
    }
    try {
      const me = await getApi().authMe();
      setStoredAuthUser(me.user);
      if (!cached) useUiStore.getState().restoreLastPage();
      set({ status: 'authenticated', user: me.user, error: null });
    } catch (err) {
      // 仅当后端明确判定令牌失效（401）才登出；其它错误（网络/超时）保留缓存登录态。
      const unauthorized = err instanceof ApiError && err.status === 401;
      if (unauthorized || !cached) dropSession();
    }
  },

  login: async (email, password) => {
    set({ busy: true, error: null });
    try {
      const session = await getApi().authLogin({ email, password });
      adoptSession(session.token, session.user);
      return true;
    } catch (err) {
      set({
        busy: false,
        error: err instanceof Error ? err.message : '登录失败',
      });
      return false;
    }
  },

  register: async (email, password, displayName, verificationCode) => {
    set({ busy: true, error: null });
    try {
      const session = await getApi().authRegister({
        email,
        password,
        ...(displayName?.trim() ? { display_name: displayName.trim() } : {}),
        ...(verificationCode?.trim() ? { verification_code: verificationCode.trim() } : {}),
      });
      adoptSession(session.token, session.user);
      return true;
    } catch (err) {
      set({
        busy: false,
        error: err instanceof Error ? err.message : '注册失败',
      });
      return false;
    }
  },

  logout: async () => {
    try {
      await getApi().authLogout();
    } catch {
      /* 令牌已失效也必须清本地状态 */
    }
    dropSession();
  },

  clearError: () => set({ error: null }),

  resetForTest: () => {
    clearFinanceSession();
    clearStoredAuthToken();
    resetApiClient();
    set({ status: 'checking', user: null, error: null, busy: false });
  },
}));
