/**
 * authStore.test.ts —— 登录态恢复/持久化回归测试（用户反馈「刷新被登出」）。
 *
 * 覆盖：
 *  1. 有令牌+缓存资料时刷新即进入已登录态；
 *  2. 仅当后端 401（令牌失效）才登出；
 *  3. 网络抖动（非 401）不登出，保留缓存登录态；
 *  4. 登录成功后令牌与用户资料写入持久化存储。
 *
 * 用内存 Storage 注入，避免依赖 jsdom 的 localStorage 可用性差异。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from './authStore';
import { LAST_PAGE_STORAGE, useUiStore } from './uiStore';
import { setApi } from '../api';
import {
  ApiError,
  AUTH_TOKEN_STORAGE,
  AUTH_USER_STORAGE,
  getStoredAuthToken,
  getStoredAuthUser,
} from '../api/client';
import type { ApiClient } from '../api/client';

const USER = { id: 'usr-1', username: 'alice', display_name: 'Alice' };

function createStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  } as Storage;
}

function fakeApi(overrides: Partial<ApiClient>): ApiClient {
  return { authMe: async () => ({ user: USER, expires_at: '' }), ...overrides } as ApiClient;
}

describe('authStore 刷新保持登录', () => {
  let store: Storage;
  let sessionStore: Storage;
  beforeEach(() => {
    store = createStorage();
    sessionStore = createStorage();
    vi.stubGlobal('localStorage', store);
    vi.stubGlobal('sessionStorage', sessionStore);
    useAuthStore.getState().resetForTest();
    useUiStore.getState().resetForTest();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('有令牌+缓存资料：刷新即已登录，并随后校验', async () => {
    store.setItem(AUTH_TOKEN_STORAGE, 'tok');
    store.setItem(AUTH_USER_STORAGE, JSON.stringify(USER));
    sessionStore.setItem(LAST_PAGE_STORAGE, 'home');
    setApi(fakeApi({}));
    await useAuthStore.getState().restore();
    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(useAuthStore.getState().user?.username).toBe('alice');
    // v1.82：刷新恢复登录态时回到刷新前的主页
    expect(useUiStore.getState().homeOpen).toBe(true);
  });

  it('后端 401：令牌失效 → 登出并清空令牌', async () => {
    store.setItem(AUTH_TOKEN_STORAGE, 'tok');
    store.setItem(AUTH_USER_STORAGE, JSON.stringify(USER));
    setApi(fakeApi({ authMe: async () => { throw new ApiError(401, 'expired', null); } }));
    await useAuthStore.getState().restore();
    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(getStoredAuthToken()).toBeNull();
  });

  it('网络抖动（非 401）：不登出，保留缓存登录态', async () => {
    store.setItem(AUTH_TOKEN_STORAGE, 'tok');
    store.setItem(AUTH_USER_STORAGE, JSON.stringify(USER));
    setApi(fakeApi({ authMe: async () => { throw new Error('network down'); } }));
    await useAuthStore.getState().restore();
    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(getStoredAuthToken()).toBe('tok');
  });

  it('登录成功：令牌与用户资料持久化', async () => {
    setApi(fakeApi({
      authLogin: async () => ({ token: 'newtok', expires_at: '', user: USER }),
    } as Partial<ApiClient>));
    const ok = await useAuthStore.getState().login('alice', 'pw');
    expect(ok).toBe(true);
    expect(getStoredAuthToken()).toBe('newtok');
    expect(getStoredAuthUser()?.username).toBe('alice');
    expect(useUiStore.getState().homeOpen).toBe(true);
  });
});
