/**
 * ConfirmationPrompt.test.tsx —— v1.20 确认闸门 UI（对话内嵌确认卡片）。
 *
 * 覆盖：展示 question/summary；点「确认」→ decideConfirmation(confirm) 并清
 * 掉 pending；无 pending → 不渲染；提交失败 → 内联错误且保留 pending。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConfirmationPrompt } from './ConfirmationPrompt';
import { setApi } from '../../api';
import { ApiError } from '../../api/client';
import { createFakeApi, type FakeApiClient } from '../../test/fakeApi';
import { useAppStore } from '../../store/appStore';

let client: FakeApiClient | null = null;

function seedPending(): void {
  client = createFakeApi();
  setApi(client);
  useAppStore.getState().resetForTest();
  useAppStore.setState({
    activeConversationId: 'c-1',
    pendingConfirmationByCid: {
      'c-1': {
        confirmationId: 'cf-1',
        messageId: 'm-1',
        question: '确认开始计算 H2 吗？',
        summary: 'H2 / sto-3g',
      },
    },
  });
}

afterEach(() => {
  client?.dispose();
  client = null;
});

describe('ConfirmationPrompt（v1.20 确认闸门）', () => {
  it('展示 question/summary；点确认 → decideConfirmation(confirm) 并清掉 pending', async () => {
    seedPending();
    render(<ConfirmationPrompt />);
    expect(screen.getByTestId('confirmation-question')).toHaveTextContent('确认开始计算 H2 吗？');
    expect(screen.getByText('H2 / sto-3g')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('confirmation-confirm'));
    await waitFor(() =>
      expect(useAppStore.getState().pendingConfirmationByCid['c-1']).toBeUndefined(),
    );
    expect(client?.lastConfirmationCall).toEqual({
      cid: 'c-1',
      confirmationId: 'cf-1',
      decision: 'confirm',
    });
  });

  it('点取消 → decideConfirmation(cancel)', async () => {
    seedPending();
    render(<ConfirmationPrompt />);
    fireEvent.click(screen.getByTestId('confirmation-cancel'));
    await waitFor(() =>
      expect(client?.lastConfirmationCall?.decision).toBe('cancel'),
    );
  });

  it('无 pending → 不渲染', () => {
    client = createFakeApi();
    setApi(client);
    useAppStore.getState().resetForTest();
    const { container } = render(<ConfirmationPrompt />);
    expect(container).toBeEmptyDOMElement();
  });

  it('提交失败 → 内联错误且保留 pending', async () => {
    seedPending();
    setApi({
      ...client!,
      async decideConfirmation() {
        throw new ApiError(500, 'backend boom', null);
      },
    });
    render(<ConfirmationPrompt />);
    fireEvent.click(screen.getByTestId('confirmation-confirm'));
    await waitFor(() => expect(useAppStore.getState().confirmationError).toBeTruthy());
    expect(useAppStore.getState().pendingConfirmationByCid['c-1']?.confirmationId).toBe('cf-1');
    expect(screen.getByRole('alert')).toHaveTextContent('backend boom');
  });
});
