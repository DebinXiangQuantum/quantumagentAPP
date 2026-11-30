/** 任务历史清理：只移除当前用户已结束任务，运行中任务保留。 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setApi } from '../../api';
import { createFakeApi, type FakeApiClient } from '../../test/fakeApi';
import { useAppStore } from '../../store/appStore';
import { useUiStore } from '../../store/uiStore';
import { InspectorPanel } from './InspectorPanel';

let client: FakeApiClient;

describe('InspectorPanel task history', () => {
  beforeEach(async () => {
    client = createFakeApi();
    setApi(client);
    useAppStore.getState().resetForTest();
    useUiStore.getState().resetForTest();
    useUiStore.setState({ inspectorOpen: true, inspectorTab: 'dag' });
    useAppStore.setState({
      booted: true,
      activeConversationId: null,
      tasks: await client.listTasks(),
    });
  });

  it('清空按钮删除已结束任务并保留运行中任务', async () => {
    render(<InspectorPanel />);
    const button = screen.getByTestId('clear-task-history');
    expect(button).toHaveTextContent('清空历史任务');

    fireEvent.click(button);

    await waitFor(() => {
      const ids = useAppStore.getState().tasks.map((task) => task.id);
      expect(ids).toEqual(['t-2']);
    });
    expect(screen.queryByTestId('clear-task-history')).toBeNull();
  });
});
