/** ConversationPanel.test.tsx —— 对话区右侧会话列表：删除入口与当前会话切换。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConversationPanel } from './ConversationPanel';
import { setApi } from '../../api';
import { useAppStore } from '../../store/appStore';
import { useUiStore } from '../../store/uiStore';
import { createFakeApi, type FakeApiClient } from '../../test/fakeApi';
import { TEST_CONVERSATIONS, TEST_MESSAGES_BY_CID } from '../../test/data';

describe('ConversationPanel 会话列表', () => {
  let api: FakeApiClient;

  beforeEach(() => {
    api = createFakeApi();
    setApi(api);
    useAppStore.getState().resetForTest();
    useUiStore.getState().resetForTest();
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
    render(<ConversationPanel />);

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

  it('点击会话切换当前会话', () => {
    render(<ConversationPanel />);
    fireEvent.click(screen.getByText('H2 分子 VQE 基态能量'));
    expect(useAppStore.getState().activeConversationId).toBe('c-1');
  });

  it('v1.44：点收起按钮 → conversationPanelOpen=false', () => {
    render(<ConversationPanel />);
    fireEvent.click(screen.getByTestId('conversation-panel-close'));
    expect(useUiStore.getState().conversationPanelOpen).toBe(false);
  });
});

describe('v1.57 会话搜索', () => {
  it('输入关键词按标题过滤，清空恢复全部', () => {
    useAppStore.setState({
      booted: true,
      conversations: structuredClone(TEST_CONVERSATIONS),
      activeConversationId: 'c-2',
      messagesByCid: structuredClone(TEST_MESSAGES_BY_CID),
      loadedCids: { 'c-2': true },
    });
    render(<ConversationPanel />);
    const input = screen.getByTestId('conversation-search');
    fireEvent.change(input, { target: { value: 'VQE' } });
    expect(screen.getByText('H2 分子 VQE 基态能量')).toBeInTheDocument();
    expect(screen.queryByText('Q0 单比特校准')).toBeNull();
    fireEvent.change(input, { target: { value: '不存在的词' } });
    expect(screen.getByText('没有匹配的会话')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByText('Q0 单比特校准')).toBeInTheDocument();
  });
});
