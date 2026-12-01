/**
 * CreditsPage.test.tsx —— 用户「我的积分」子页面（v1.15）。
 *
 * 覆盖：
 *  1. 顶栏「积分」按钮可从任意状态打开积分页（不依赖侧栏设置）；
 *  2. 页面展示剩余积分余额、全局积分倍率、积分使用情况；
 *  3. 顶栏「设置」按钮可打开设置页（侧栏折叠时也能进设置）。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { AppShell } from '../layout/AppShell';
import { useUiStore } from '../../store/uiStore';
import { useAppStore } from '../../store/appStore';
import { setApi } from '../../api';
import { createFakeApi } from '../../test/fakeApi';

describe('我的积分子页面', () => {
  beforeEach(() => {
    useUiStore.getState().resetForTest();
    useAppStore.getState().resetForTest();
    setApi(createFakeApi());
  });

  it('顶栏「积分」按钮打开积分页并展示余额/倍率/使用情况', async () => {
    render(<AppShell />);
    fireEvent.click(screen.getByTestId('open-credits'));
    expect(screen.getByTestId('credits-page')).toBeInTheDocument();
    expect(await screen.findByTestId('credits-balance')).toBeInTheDocument();
    expect(screen.getByTestId('credits-usage')).toBeInTheDocument();
    // 倍率（全局积分使用倍率）在页面可见。
    expect(screen.getByTestId('credits-multiplier-inline')).toBeInTheDocument();
  });

  it('积分页可返回对话；返回后侧栏与对话区恢复', async () => {
    render(<AppShell />);
    fireEvent.click(screen.getByTestId('open-credits'));
    fireEvent.click(screen.getByTestId('close-credits'));
    expect(screen.queryByTestId('credits-page')).toBeNull();
    expect(screen.getByTestId('chat-panel')).toBeInTheDocument();
  });

  it('侧栏折叠时仍可用顶栏「设置」按钮打开设置页', async () => {
    render(<AppShell />);
    useUiStore.getState().setSidebarCollapsed(true);
    fireEvent.click(screen.getByTestId('open-settings-topbar'));
    expect(screen.getByTestId('settings-page')).toBeInTheDocument();
  });
});
