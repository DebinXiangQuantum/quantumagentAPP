/** HomePage：平台主页（点击侧栏产品名进入）的功能卡片与跳转（v1.75）。 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { HomePage } from './HomePage';
import { useUiStore } from '../../store/uiStore';

describe('HomePage 平台主页', () => {
  beforeEach(() => {
    useUiStore.getState().resetForTest();
    useUiStore.setState({ homeOpen: true });
    window.location.hash = '';
  });

  it('展示全部功能入口卡片', () => {
    render(<HomePage />);
    expect(screen.getByTestId('home-page')).toBeInTheDocument();
    for (const id of [
      'chat', 'studio', 'trajectories', 'credits', 'usage-log', 'hardware', 'dag', 'finance', 'settings',
    ]) {
      expect(screen.getByTestId(`home-card-${id}`)).toBeInTheDocument();
    }
  });

  it('点击「积分与倍率」卡片进入积分页并关闭主页', () => {
    render(<HomePage />);
    fireEvent.click(screen.getByTestId('home-card-credits'));
    expect(useUiStore.getState().creditsOpen).toBe(true);
    expect(useUiStore.getState().homeOpen).toBe(false);
  });

  it('点击「对话」卡片回到对话页', () => {
    render(<HomePage />);
    fireEvent.click(screen.getByTestId('home-card-chat'));
    expect(useUiStore.getState().homeOpen).toBe(false);
  });

  it('点击「分子画板」卡片写入画板地址并关闭主页', () => {
    render(<HomePage />);
    fireEvent.click(screen.getByTestId('home-card-studio'));
    expect(window.location.hash).toBe('#/molecule-studio');
    expect(useUiStore.getState().homeOpen).toBe(false);
  });
});
