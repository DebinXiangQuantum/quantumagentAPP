/** ChatHero.test.tsx —— v1.23 对话区引导页（LangSmith 风格空态）。 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ChatHero } from './ChatHero';

describe('ChatHero', () => {
  it('渲染标题与两张入口卡片，点击各自回调', () => {
    const onNewChat = vi.fn();
    const onOpenStudio = vi.fn();
    render(<ChatHero onNewChat={onNewChat} onOpenStudio={onOpenStudio} />);
    expect(screen.getByText('你想从哪里开始？')).toBeInTheDocument();
    expect(screen.getByText('开始新对话')).toBeInTheDocument();
    expect(screen.getByText('打开分子画板')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('hero-new-chat'));
    expect(onNewChat).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('hero-open-studio'));
    expect(onOpenStudio).toHaveBeenCalledTimes(1);
  });
});
