/** FinancePage.test.tsx —— 「量子金融」iframe 页（v1.29 / v1.30 / v1.32 / v1.38）。 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { FRAME_CSS, FinancePage, enhanceChipsSlider } from './FinancePage';
import { setApi } from '../../api';
import type { ApiClient } from '../../api/client';
import { useUiStore } from '../../store/uiStore';

function stubFinanceApi(): void {
  setApi({
    financeSession: async () => ({
      token: 'jwt-fin',
      user: { id: 1, username: 'qap_x', role: 'USER' },
    }),
  } as unknown as ApiClient);
}

describe('FinancePage 量子金融', () => {
  beforeEach(() => {
    useUiStore.getState().resetForTest();
  });
  afterEach(() => {
    localStorage.clear();
  });

  it('同步登录态后嵌入 iframe（按 financePath 定位子路由），并写入量子金融 token', async () => {
    stubFinanceApi();
    render(<FinancePage />);
    expect(screen.getByTestId('finance-page')).toBeInTheDocument();
    const frame = (await screen.findByTestId('finance-frame')) as HTMLIFrameElement;
    expect(frame.getAttribute('src')).toBe('/quantumFinance/home');
    // v1.32：统一 UI —— 本页不再有标题栏 /「在新窗口打开」按钮
    expect(screen.queryByTestId('finance-open-new')).toBeNull();
    // v1.30：登录与平台合并——量子金融前端的 localStorage 键已注入
    expect(localStorage.getItem('token')).toBe('jwt-fin');
    const persisted = JSON.parse(localStorage.getItem('user-storage') ?? '{}');
    expect(persisted.state?.token).toBe('jwt-fin');
    expect(persisted.state?.userInfo?.username).toBe('qap_x');
  });

  it('左侧子导航切换 financePath 时 iframe 地址随之切换', async () => {
    stubFinanceApi();
    render(<FinancePage />);
    const frame = (await screen.findByTestId('finance-frame')) as HTMLIFrameElement;
    act(() => useUiStore.getState().setFinancePath('/quantum-chips'));
    expect(frame.getAttribute('src')).toBe('/quantumFinance/quantum-chips');
  });

  it('会话接口失败时仍渲染 iframe（回落量子金融自身登录页）', async () => {
    setApi({
      financeSession: async () => {
        throw new Error('502');
      },
    } as unknown as ApiClient);
    render(<FinancePage />);
    expect(await screen.findByTestId('finance-frame')).toBeInTheDocument();
    expect(localStorage.getItem('token')).toBeNull();
  });

  it('v1.38：注入样式覆盖真机配置页高度（min-height:100vh）', () => {
    expect(FRAME_CSS).toContain('.real-machine-config-page');
    expect(FRAME_CSS).toContain('{min-height:100vh !important}');
  });

  it('v1.38：量子芯片「芯片列表」改成轮播滑块（加类名 + 箭头 + 计数）', () => {
    document.body.innerHTML =
      '<div class="qchip-resource-board">' +
      '<div class="qchip-pane-head"></div>' +
      '<div class="qchip-card-grid"><article>a</article><article>b</article><article>c</article></div>' +
      '</div>';
    enhanceChipsSlider(document);
    const grid = document.querySelector<HTMLElement>('.qchip-card-grid')!;
    expect(grid.classList.contains('qap-chip-slider')).toBe(true);
    expect(document.querySelectorAll('.qap-chip-slider-btn')).toHaveLength(2);
    expect(document.querySelector('.qap-chip-slider-ind')?.textContent).toBe('1 / 3');
    // 再次调用不重复插入
    enhanceChipsSlider(document);
    expect(document.querySelectorAll('.qap-chip-slider-nav')).toHaveLength(1);
    expect(FRAME_CSS).toContain('qap-chip-slider');
    document.body.innerHTML = '';
  });
});
