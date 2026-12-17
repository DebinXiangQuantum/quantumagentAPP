/** 画板深链通过平台登录进入，覆盖首次访问、登录、刷新以及页内地址切换。 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import './components/molecule-studio/test/setup';
import { setApi } from './api';
import { useAppStore } from './store/appStore';
import { useAuthStore } from './store/authStore';
import { useUiStore } from './store/uiStore';
import { createFakeApi } from './test/fakeApi';

// jsdom 只验证真实页面、路由和登录流程。SVG 编辑器和 WebGL 在浏览器中验证。
vi.mock('./components/molecule-studio/components/board/KetcherBoard', () => ({ KetcherBoard: () => null }));
vi.mock('./components/molecule-studio/components/viewer/Molecule3DViewer', () => ({ Molecule3DViewer: () => null }));

const studio = '#/molecule-studio';
const boardTab = () => screen.findByTestId('molecule-studio', {}, { timeout: 8000 });

/** 模拟浏览器完成同页 hash 导航后的事件。replaceState 本身不触发 hashchange。 */
function navigate(hash: string): void {
  act(() => {
    window.history.replaceState(null, '', `/${hash}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

describe('登录后的分子画板深链', () => {
  beforeEach(() => {
    useUiStore.getState().resetForTest();
    useAuthStore.getState().resetForTest();
    setApi(createFakeApi());
    vi.spyOn(useAppStore.getState(), 'bootstrap').mockResolvedValue();
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  it('已登录时直接打开画板，刷新后仍显示相同页面', async () => {
    useAuthStore.setState({ status: 'authenticated' });
    navigate(studio);
    const view = render(<App />);
    expect(await boardTab()).toBeVisible();
    expect(screen.getByTestId('studio-embed')).toContainElement(screen.getByTestId('molecule-studio'));
    expect(screen.getByTestId('nav-studio')).toBeVisible();
    expect(screen.queryByTestId('studio-back-to-platform')).not.toBeInTheDocument();
    expect(screen.getByTestId('studio-send-to-chat')).toBeVisible();
    expect(screen.getByRole('button', { name: '下载分子' })).toBeVisible();
    expect(await screen.findByRole('button', { name: '运行代码' })).toBeVisible();
    expect(screen.getByRole('button', { name: /上传文件/ })).toBeVisible();
    view.unmount();
    render(<App />);
    expect(await boardTab()).toBeVisible();
    expect(window.location.hash).toBe(studio);
  });

  it('未登录先显示登录页，登录成功后停留在原来的画板链接', async () => {
    const api = createFakeApi();
    const account = { email: 'studio@example.test', password: 'studio-test-only' };
    await api.authSendCode({ email: account.email, purpose: 'register' });
    await api.authRegister({ ...account, verification_code: '123456' });
    setApi(api);
    navigate(studio);
    render(<App />);
    expect(await screen.findByTestId('auth-username')).toBeVisible();
    expect(screen.queryByTestId('molecule-studio')).toBeNull();
    fireEvent.change(screen.getByTestId('auth-username'), { target: { value: account.email } });
    fireEvent.change(screen.getByTestId('auth-password'), { target: { value: account.password } });
    fireEvent.click(screen.getByRole('button', { name: '登录平台' }));
    expect(await boardTab()).toBeVisible();
    expect(window.location.hash).toBe(studio);
    act(() => useAuthStore.setState({ status: 'anonymous', user: null }));
    expect(screen.getByTestId('auth-username')).toBeVisible();
    expect(screen.queryByTestId('molecule-studio')).toBeNull();
  });

  it.each(['open-settings', 'nav-credits', 'nav-hardware', 'nav-dag', 'nav-finance'])(
    '从 %s 切换到分子画板再回到对话',
    async (from) => {
      useAuthStore.setState({ status: 'authenticated' });
      render(<App />);
      fireEvent.click(screen.getByTestId(from));
      fireEvent.click(screen.getByTestId('nav-studio'));
      expect(await screen.findByTestId('studio-embed')).toBeVisible();
      expect(window.location.hash).toBe(studio);
      fireEvent.click(screen.getByTestId('nav-overview'));
      expect(screen.getByTestId('chat-panel')).toBeVisible();
      expect(window.location.hash).toBe('');
    },
  );

  it('工作台提供「分子画板」入口，近似地址无效，切换画板、轨迹和首页时遵循地址', async () => {
    useAuthStore.setState({ status: 'authenticated' });
    navigate('#/molecule-studio-other');
    render(<App />);
    expect(screen.getByTestId('chat-panel')).toBeVisible();
    expect(screen.queryByRole('link', { name: /画板/ })).toBeNull();
    const studioBtn = screen.getByTestId('nav-studio');
    expect(studioBtn).toBeVisible();
    act(() => {
      fireEvent.click(studioBtn);
    });
    expect(await boardTab()).toBeVisible();
    expect(window.location.hash).toBe(studio);
    navigate(studio);
    expect(await boardTab()).toBeVisible();
    navigate('#/trajectories?run=demo');
    expect(await screen.findByTestId('trajectory-page')).toBeVisible();
    expect(window.location.hash).toBe('#/trajectories?run=demo');
    navigate(studio);
    expect(await boardTab()).toBeVisible();
    navigate('');
    expect(screen.getByTestId('chat-panel')).toBeVisible();
    expect(window.location.hash).toBe('');
  });
});
