/** FinancePage.test.tsx —— 「量子金融」iframe 页（v1.29 / v1.30）。 */
import { afterEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { FinancePage } from './FinancePage';
import { setApi } from '../../api';
import type { ApiClient } from '../../api/client';

function stubFinanceApi(): void {
  setApi({
    financeSession: async () => ({
      token: 'jwt-fin',
      user: { id: 1, username: 'qap_x', role: 'USER' },
    }),
  } as unknown as ApiClient);
}

describe('FinancePage 量子金融', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('同步登录态后嵌入 iframe，并把量子金融 token 写入本地存储', async () => {
    stubFinanceApi();
    render(<FinancePage />);
    expect(screen.getByTestId('finance-page')).toBeInTheDocument();
    const frame = (await screen.findByTestId('finance-frame')) as HTMLIFrameElement;
    expect(frame.getAttribute('src')).toContain('/quantumFinance/');
    const link = screen.getByTestId('finance-open-new') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe(frame.getAttribute('src'));
    expect(link.getAttribute('target')).toBe('_blank');
    // v1.30：登录与平台合并——量子金融前端的 localStorage 键已注入
    expect(localStorage.getItem('token')).toBe('jwt-fin');
    const persisted = JSON.parse(localStorage.getItem('user-storage') ?? '{}');
    expect(persisted.state?.token).toBe('jwt-fin');
    expect(persisted.state?.userInfo?.username).toBe('qap_x');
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
});
