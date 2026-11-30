/** MyNodesSection：普通用户私有服务器/节点新增/删除（/me/hardware/nodes，fakeApi 驱动）。 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setApi } from '../../api';
import { createFakeApi } from '../../test/fakeApi';
import { MyNodesSection, validateMyNodeDraft } from './MyNodesSection';

describe('MyNodesSection', () => {
  beforeEach(() => { setApi(createFakeApi()); });

  it('空态 → 新增 A100 GPU 节点后出现并按 host 归组', async () => {
    render(<MyNodesSection />);
    await screen.findByTestId('my-node-new');
    expect(screen.getByText(/还没有私有节点/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('my-node-new'));
    fireEvent.change(screen.getByTestId('my-node-ref'), { target: { value: 'a100' } });
    fireEvent.change(screen.getByTestId('my-node-name'), { target: { value: 'A100 节点' } });
    fireEvent.change(screen.getByTestId('my-node-model'), { target: { value: 'A100-80G' } });
    fireEvent.change(screen.getByTestId('my-node-host'), { target: { value: 'A100' } });
    fireEvent.change(screen.getByTestId('my-node-ssh'), { target: { value: 'a100_ed25519' } });
    fireEvent.click(screen.getByTestId('my-node-save'));

    const row = await screen.findByTestId('my-node-row-a100');
    expect(row.textContent).toContain('A100 节点');
    // host 归组分节出现
    expect(screen.getByTestId('my-node-host-A100')).toBeInTheDocument();
  });

  it('两段式删除私有节点', async () => {
    render(<MyNodesSection />);
    await screen.findByTestId('my-node-new');
    fireEvent.click(screen.getByTestId('my-node-new'));
    fireEvent.change(screen.getByTestId('my-node-ref'), { target: { value: 'tmp' } });
    fireEvent.change(screen.getByTestId('my-node-name'), { target: { value: 'tmp' } });
    fireEvent.change(screen.getByTestId('my-node-model'), { target: { value: 'm' } });
    fireEvent.click(screen.getByTestId('my-node-save'));
    await screen.findByTestId('my-node-row-tmp');
    fireEvent.click(screen.getByTestId('my-node-delete-tmp'));
    fireEvent.click(screen.getByTestId('my-node-delete-tmp'));
    await waitFor(() => expect(screen.queryByTestId('my-node-row-tmp')).toBeNull());
  });

  it('validateMyNodeDraft：非法 ID / 空名称 / 非法容量', () => {
    expect(validateMyNodeDraft({
      ref: 'bad id!', kind: 'gpu', name: '', model: '', capacity: '0', host: '',
      status: 'online', ssh_key: '', exec_url: '', vram_total_gb: '', cpu_cores: '', memory_total_gb: '',
    })).toEqual({ ref: 'nodes.error.id', name: 'nodes.error.required', model: 'nodes.error.required', capacity: 'nodes.error.capacity' });
  });
});
