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


  it('任务列表点击卡片进入专属 DAG 子页，返回按钮回到列表', async () => {
    render(<InspectorPanel />);
    expect(screen.getAllByTestId(/^dag-task-/)).toHaveLength(3);
    expect(screen.getByText('任务列表')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('dag-task-t-1'));

    expect(screen.getByTestId('dag-back-list')).toBeInTheDocument();
    expect(screen.getByTestId('dag-node-s-0')).toBeInTheDocument();
    expect(screen.queryByTestId('dag-task-t-1')).toBeNull();

    fireEvent.click(screen.getByTestId('dag-back-list'));
    expect(screen.getAllByTestId(/^dag-task-/)).toHaveLength(3);
  });

  it('搜索框按任务名称/ID 过滤', () => {
    render(<InspectorPanel />);
    const input = screen.getByTestId('dag-search') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'VQE' } });
    expect(screen.getAllByTestId(/^dag-task-/)).toHaveLength(1);
    expect(screen.getByTestId('dag-task-t-1')).toBeInTheDocument();
    expect(screen.queryByTestId('dag-task-t-2')).toBeNull();

    fireEvent.change(input, { target: { value: 't-2' } });
    expect(screen.getAllByTestId(/^dag-task-/)).toHaveLength(1);
    expect(screen.getByTestId('dag-task-t-2')).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 't-1' } });
    expect(screen.getByTestId('dag-task-t-1')).toBeInTheDocument();
  });

  it('任务超过一页时分页展示，每页最多 10 个', () => {
    const base = useAppStore.getState().tasks[0];
    useAppStore.setState({
      tasks: Array.from({ length: 12 }, (_, i) => ({
        ...base,
        id: `bulk-${i}`,
        name: `bulk-task-${i}`,
      })),
    });
    render(<InspectorPanel />);
    expect(screen.getAllByTestId(/^dag-task-/)).toHaveLength(10);
    expect(screen.getByTestId('dag-page-info')).toHaveTextContent('第 1 / 2 页');
    expect(screen.getByTestId('dag-page-prev')).toBeDisabled();

    fireEvent.click(screen.getByTestId('dag-page-next'));
    expect(screen.getAllByTestId(/^dag-task-/)).toHaveLength(2);
    expect(screen.getByTestId('dag-page-info')).toHaveTextContent('第 2 / 2 页');
    expect(screen.getByTestId('dag-page-next')).toBeDisabled();
  });
});
