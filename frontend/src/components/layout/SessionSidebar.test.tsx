/** SessionSidebar.test.tsx —— 会话删除入口与当前会话切换行为。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SessionSidebar } from './SessionSidebar';
import { setApi } from '../../api';
import { useAppStore } from '../../store/appStore';
import { useUiStore } from '../../store/uiStore';
import { createFakeApi, type FakeApiClient } from '../../test/fakeApi';
import { TEST_CONVERSATIONS, TEST_MESSAGES_BY_CID } from '../../test/data';

describe('SessionSidebar 删除会话', () => {
  let api: FakeApiClient;

  beforeEach(() => {
    api = createFakeApi();
    setApi(api);
    useAppStore.getState().resetForTest();
    useAppStore.setState({
      booted: true,
      conversations: structuredClone(TEST_CONVERSATIONS),
      activeConversationId: 'c-2',
      messagesByCid: structuredClone(TEST_MESSAGES_BY_CID),
      loadedCids: { 'c-2': true },
    });
  });

  afterEach(() => {
    api.dispose();
    vi.unstubAllGlobals();
  });

  it('取消确认不删除；确认后删除当前会话并自动切换到下一条', async () => {
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.stubGlobal('confirm', confirm);
    render(<SessionSidebar />);

    fireEvent.click(screen.getByTestId('delete-conversation-c-2'));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().conversations.some((c) => c.id === 'c-2')).toBe(true);

    fireEvent.click(screen.getByTestId('delete-conversation-c-2'));
    await waitFor(() => {
      expect(useAppStore.getState().conversations.some((c) => c.id === 'c-2')).toBe(false);
    });
    expect(useAppStore.getState().activeConversationId).toBe('c-1');
    expect(useAppStore.getState().messagesByCid['c-2']).toBeUndefined();
  });

  it('LangSmith 风格侧栏：工作区 + 导航（轨迹 / 积分 / 设置）', () => {
    useUiStore.getState().resetForTest();
    render(<SessionSidebar />);
    expect(screen.getByTestId('sidebar-workspace')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('nav-trajectories'));
    expect(useUiStore.getState().trajectoriesOpen).toBe(true);
    fireEvent.click(screen.getByTestId('nav-overview'));
    expect(useUiStore.getState().trajectoriesOpen).toBe(false);
    fireEvent.click(screen.getByTestId('nav-credits'));
    expect(useUiStore.getState().creditsOpen).toBe(true);
    fireEvent.click(screen.getByTestId('open-settings'));
    expect(useUiStore.getState().settingsOpen).toBe(true);
  });
});
