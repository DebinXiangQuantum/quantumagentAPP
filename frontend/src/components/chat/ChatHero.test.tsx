/** ChatHero.test.tsx —— v1.23 对话区引导页（LangSmith 风格空态；v1.44 改为 进入新对话 / 查看旧对话）。 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ChatHero } from './ChatHero';

describe('ChatHero', () => {
  it('渲染标题与两张入口卡片（进入新对话 / 查看旧对话），没有分子画板', () => {
    const onNewChat = vi.fn();
    const onViewHistory = vi.fn();
    render(<ChatHero onNewChat={onNewChat} onViewHistory={onViewHistory} />);
    expect(screen.getByText('你想从哪里开始？')).toBeInTheDocument();
    expect(screen.getByText('进入新对话')).toBeInTheDocument();
    expect(screen.getByText('查看旧对话')).toBeInTheDocument();
    expect(screen.queryByText('打开分子画板')).toBeNull();
    expect(screen.queryByTestId('hero-open-studio')).toBeNull();

    fireEvent.click(screen.getByTestId('hero-new-chat'));
    expect(onNewChat).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('hero-view-history'));
    expect(onViewHistory).toHaveBeenCalledTimes(1);
  });
});
