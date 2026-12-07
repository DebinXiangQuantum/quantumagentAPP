import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { fireEvent, waitFor } from '@testing-library/react';
import { TopBar } from './TopBar';
import { useAppStore as useStudioStore } from '../../store/appStore';
import { useAppStore as useChatStore } from '../../../../store/appStore';

const MOL = {
  name: '', atoms: [{ element: 'O', charge: 0, radical: 0 }], bonds: [],
  coords: [[0, 0, 0] as [number, number, number]], totalCharge: 0, multiplicity: 1,
  source: { kind: 'board' as const, label: '' }, bondsPerceived: false,
  geometryGenerated: true, warnings: [],
};

describe('分子画板顶栏：返回对话 / 发送到对话', () => {
  beforeEach(() => {
    useStudioStore.setState({ current: null });
    window.location.hash = '#/molecule-studio';
  });

  it('无结构时发送按钮禁用；有结构时可发送并回到对话', async () => {
    render(<TopBar />);
    const btn = screen.getByTestId('studio-send-to-chat');
    expect(btn).toBeDisabled();

    useStudioStore.getState().setCurrent({ molecule: MOL, molfile2d: 'molfile-text', label: 'O' });
    await waitFor(() => expect(screen.getByTestId('studio-send-to-chat')).toBeEnabled());

    const spy = vi.spyOn(useChatStore.getState(), 'sendMessage').mockResolvedValue(undefined);
    fireEvent.click(screen.getByTestId('studio-send-to-chat'));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    const message = spy.mock.calls[0][0] as string;
    expect(message).toContain('【分子画板】');
    expect(message).toContain('molfile-text');
    expect(window.location.hash).toBe('');
    spy.mockRestore();
  });

  it('返回对话按钮清空画板地址', () => {
    render(<TopBar />);
    fireEvent.click(screen.getByRole('button', { name: '返回对话' }));
    expect(window.location.hash).toBe('');
  });

  it('顶栏左侧有「返回平台」按钮，点击后回到平台', () => {
    render(<TopBar />);
    window.location.hash = '#/molecule-studio';
    const back = screen.getByTestId('studio-back-to-platform');
    expect(back).toHaveTextContent('返回平台');
    fireEvent.click(back);
    expect(window.location.hash).toBe('');
  });
});
