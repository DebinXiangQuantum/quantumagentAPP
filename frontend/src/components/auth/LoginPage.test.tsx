/** 登录页行为：注册需邮箱验证码；登录只需邮箱+密码；错误密码展示后端消息。 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { setApi } from '../../api';
import {
  clearRememberedCredentials,
  getRememberedCredentials,
  setRememberedCredentials,
} from '../../api/client';
import { useAuthStore } from '../../store/authStore';
import { useAppStore } from '../../store/appStore';
import { createFakeApi } from '../../test/fakeApi';
import { LoginPage } from './LoginPage';

describe('LoginPage', () => {
  beforeEach(() => {
    useAuthStore.getState().resetForTest();
    useAppStore.getState().resetForTest();
    clearRememberedCredentials();
    setApi(createFakeApi());
  });

  it('注册（发送/输入验证码）成功后进入 authenticated，并展示用户', async () => {
    render(<LoginPage />);
    fireEvent.click(screen.getByTestId('auth-tab-register'));
    fireEvent.change(screen.getByTestId('auth-username'), { target: { value: 'alice@example.com' } });
    fireEvent.change(screen.getByTestId('auth-display-name'), { target: { value: 'Alice' } });
    fireEvent.change(screen.getByTestId('auth-password'), { target: { value: 'password-123' } });
    fireEvent.click(screen.getByTestId('auth-send-code'));
    await screen.findByTestId('auth-code-notice');
    fireEvent.change(screen.getByTestId('auth-verification-code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: '创建账户' }));

    await waitFor(() => expect(useAuthStore.getState().status).toBe('authenticated'));
    expect(useAuthStore.getState().user?.display_name).toBe('Alice');
  });

  it('登录无需验证码：错误密码展示 401 消息且保持未登录', async () => {
    render(<LoginPage />);
    expect(screen.queryByTestId('auth-verification-code')).toBeNull();
    expect(screen.queryByTestId('auth-send-code')).toBeNull();
    fireEvent.change(screen.getByTestId('auth-username'), { target: { value: 'alice@example.com' } });
    fireEvent.change(screen.getByTestId('auth-password'), { target: { value: 'wrong-pass' } });
    fireEvent.click(screen.getByRole('button', { name: '登录平台' }));

    await waitFor(() => expect(screen.getByTestId('auth-error')).toHaveTextContent('用户名或密码错误'));
    expect(useAuthStore.getState().status).toBe('checking');
  });

  it('记住账号密码：勾选后本机保存，下次打开自动填充', async () => {
    const api = createFakeApi();
    setApi(api);
    await api.authSendCode({ email: 'bob@example.com', purpose: 'register' });
    await api.authRegister({ email: 'bob@example.com', password: 'password-123', verification_code: '123456' });

    render(<LoginPage />);
    const remember = screen.getByTestId('auth-remember') as HTMLInputElement;
    expect(remember.checked).toBe(false);
    expect(screen.getByTestId('auth-username')).toHaveAttribute('autocomplete', 'username');
    expect(screen.getByTestId('auth-password')).toHaveAttribute('autocomplete', 'current-password');

    fireEvent.change(screen.getByTestId('auth-username'), { target: { value: 'bob@example.com' } });
    fireEvent.change(screen.getByTestId('auth-password'), { target: { value: 'password-123' } });
    fireEvent.click(remember);
    fireEvent.click(screen.getByRole('button', { name: '登录平台' }));

    await waitFor(() => expect(useAuthStore.getState().status).toBe('authenticated'));
    expect(getRememberedCredentials()).toEqual({ email: 'bob@example.com', password: 'password-123' });
  });

  it('刷新登录页时自动填充已记住的账号密码', () => {
    setRememberedCredentials('saved@example.com', 'saved-pass');
    render(<LoginPage />);
    expect(screen.getByTestId('auth-last-used')).toHaveTextContent('saved@example.com');
    fireEvent.click(screen.getByTestId('auth-use-another'));
    expect((screen.getByTestId('auth-username') as HTMLInputElement).value).toBe('saved@example.com');
    expect((screen.getByTestId('auth-password') as HTMLInputElement).value).toBe('saved-pass');
    expect((screen.getByTestId('auth-remember') as HTMLInputElement).checked).toBe(true);
    clearRememberedCredentials();
  });
});
