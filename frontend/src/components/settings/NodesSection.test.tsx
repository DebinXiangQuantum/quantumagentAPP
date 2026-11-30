/** NodesSection：按服务器分组 + 新增/删除节点（fakeApi 驱动）。 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setApi } from '../../api';
import { createFakeApi } from '../../test/fakeApi';
import { NodesSection, validateNodeDraft } from './NodesSection';

const draft = (over: Record<string, string> = {}) => ({
  id: 'gpu-a100-9', kind: 'gpu' as const, name: 'A100 #9', model: 'NVIDIA A100',
  capacity: '1', host: 'A100', status: 'online' as const, ssh_key: '', exec_url: '',
  vram_total_gb: '', cpu_cores: '', memory_total_gb: '', ...over,
});

describe('NodesSection', () => {
  beforeEach(() => { setApi(createFakeApi()); });

  it('按 host 分组渲染：同一服务器下多节点归组', async () => {
    render(<NodesSection adminBadge />);
    const a800 = await screen.findByTestId('node-host-A800');
    expect(a800.textContent).toContain('A800');
    expect(a800.textContent).toContain('GPU');
    expect(screen.getByTestId('node-row-gpu-a800-0')).toBeInTheDocument();
    expect(screen.getByTestId('node-row-gpu-a800-1')).toBeInTheDocument();
  });

  it('新增 A100 CPU 节点后出现在 A100 分组下', async () => {
    render(<NodesSection adminBadge />);
    await screen.findByTestId('node-host-A800');
    fireEvent.click(screen.getByTestId('node-new'));
    fireEvent.change(screen.getByTestId('node-form-id'), { target: { value: 'cpu-a100-0' } });
    fireEvent.change(screen.getByTestId('node-form-name'), { target: { value: 'A100 CPU' } });
    fireEvent.change(screen.getByTestId('node-form-model'), { target: { value: 'EPYC' } });
    fireEvent.change(screen.getByTestId('node-form-kind'), { target: { value: 'cpu' } });
    fireEvent.change(screen.getByTestId('node-form-host'), { target: { value: 'A100' } });
    fireEvent.click(screen.getByTestId('node-form-save'));
    const a100 = await screen.findByTestId('node-host-A100');
    expect(a100.textContent).toContain('A100 CPU');
    expect(screen.getByTestId('node-row-cpu-a100-0')).toBeInTheDocument();
  });

  it('两段式删除自定义节点', async () => {
    render(<NodesSection adminBadge />);
    await screen.findByTestId('node-new');
    // 先新增一个再删（基底节点不可删）
    fireEvent.click(screen.getByTestId('node-new'));
    fireEvent.change(screen.getByTestId('node-form-id'), { target: { value: 'gpu-tmp' } });
    fireEvent.change(screen.getByTestId('node-form-name'), { target: { value: 'TMP' } });
    fireEvent.change(screen.getByTestId('node-form-model'), { target: { value: 'X' } });
    fireEvent.click(screen.getByTestId('node-form-save'));
    await screen.findByTestId('node-row-gpu-tmp');
    fireEvent.click(screen.getByTestId('node-delete-gpu-tmp'));
    fireEvent.click(screen.getByTestId('node-delete-gpu-tmp'));
    await waitFor(() => expect(screen.queryByTestId('node-row-gpu-tmp')).toBeNull());
  });

  it('校验：非法 id / 空 name / 非正容量', () => {
    const errs = validateNodeDraft(draft({ id: 'bad id!', name: '', capacity: '0' }));
    expect(errs.id).toBe('nodes.error.id');
    expect(errs.name).toBe('nodes.error.required');
    expect(errs.capacity).toBe('nodes.error.capacity');
    expect(validateNodeDraft(draft())).toEqual({});
  });
});
