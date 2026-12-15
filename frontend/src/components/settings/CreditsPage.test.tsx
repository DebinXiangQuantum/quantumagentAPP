/**
 * CreditsPage.test.tsx —— 用户「我的积分」子页面（v1.15）。
 *
 * 覆盖：
 *  1. 左侧导航「积分与倍率」可打开积分页；
 *  2. 页面展示剩余积分余额、全局积分倍率、积分使用情况；
 *  3. 左侧导航底部「设置」可打开设置页。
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

  it('左侧导航「积分与倍率」打开积分页并展示余额/倍率/使用情况', async () => {
    render(<AppShell />);
    fireEvent.click(screen.getByTestId('nav-credits'));
    expect(screen.getByTestId('credits-page')).toBeInTheDocument();
    expect(await screen.findByTestId('credits-balance')).toBeInTheDocument();
    expect(screen.getByTestId('credits-usage')).toBeInTheDocument();
    // 倍率（全局积分使用倍率）在页面可见。
    expect(screen.getByTestId('credits-multiplier-inline')).toBeInTheDocument();
  });

  it('积分页可通过左侧导航切回对话', async () => {
    render(<AppShell />);
    fireEvent.click(screen.getByTestId('nav-credits'));
    fireEvent.click(screen.getByTestId('nav-overview'));
    expect(screen.queryByTestId('credits-page')).toBeNull();
    expect(screen.getByTestId('chat-panel')).toBeInTheDocument();
  });

  it('左侧导航底部「设置」可打开设置页', async () => {
    render(<AppShell />);
    fireEvent.click(screen.getByTestId('open-settings'));
    expect(screen.getByTestId('settings-page')).toBeInTheDocument();
  });
});
