/** StepTimeline.test.tsx —— v1.18 思考 / 工具调用步骤逐条展示。 */
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { StepTimeline } from './StepTimeline';
import { MessageBubble } from './MessageBubble';
import type { Message, MessageStep } from '../../types/domain';

const STEPS: MessageStep[] = [
  { kind: 'reasoning', content: '先想一下用什么方法。' },
  { kind: 'tool', tool: 'query_hardware', arguments: '{"kind":"qpu"}', result: '{"nodes":[]}', status: 'completed' },
  { kind: 'reasoning', content: '再看一下节点情况。' },
];

describe('StepTimeline', () => {
  it('按发生顺序逐条渲染：思考 → 工具调用 → 思考', () => {
    render(<StepTimeline steps={STEPS} />);
    const items = screen.getAllByTestId('step-item');
    expect(items.map((i) => i.getAttribute('data-kind'))).toEqual([
      'reasoning',
      'tool',
      'reasoning',
    ]);
  });

  it('思考步骤可展开看全文；工具步骤可展开看参数与结果', () => {
    render(<StepTimeline steps={STEPS} />);
    const reasoning = screen.getAllByTestId('step-reasoning')[0];
    fireEvent.click(reasoning.querySelector('button')!);
    expect(reasoning.textContent).toContain('先想一下用什么方法。');

    const tool = screen.getByTestId('step-tool');
    expect(tool.textContent).toContain('query_hardware');
    fireEvent.click(screen.getByTestId('step-tool-toggle'));
    expect(screen.getByTestId('step-tool-body').textContent).toContain('"kind": "qpu"');
    expect(screen.getByTestId('step-tool-body').textContent).toContain('"nodes"');
  });

  it('左侧竖线时间线：每步一个节点，顶部有「已执行 N 条命令」汇总', () => {
    render(<StepTimeline steps={STEPS} />);
    // 3 步里 1 条工具步骤 → 汇总头「已执行 1 条命令」
    expect(screen.getByTestId('step-timeline-summary').textContent).toContain('已执行 1 条命令');
    // 每步一个节点徽标，且不再渲染独立的卡片式 .tool-step 容器
    expect(document.querySelectorAll('.step-node').length).toBe(3);
    expect(document.querySelectorAll('.tool-step').length).toBe(0);
  });

  it('没有工具步骤时不渲染汇总头', () => {
    render(<StepTimeline steps={[{ kind: 'reasoning', content: '只想不做。' }]} />);
    expect(screen.queryByTestId('step-timeline-summary')).toBeNull();
  });

  it('工具运行中显示执行中状态', () => {
    render(
      <StepTimeline
        steps={[{ kind: 'tool', tool: 'chemflow_run_molecule', arguments: '{}', status: 'running' }]}
      />,
    );
    expect(screen.getByTestId('step-tool-status').textContent).toMatch(/执行中/);
  });
});

describe('MessageBubble steps', () => {
  const base: Message = {
    id: 'm-1',
    conversation_id: 'c-1',
    role: 'assistant',
    content: '正文',
    reasoning: '先想一下用什么方法。再看一下节点情况。',
    agent_id: 'orchestrator',
    artifacts: [],
    created_at: '2026-10-13T08:00:00Z',
  };

  it('有 steps 时渲染步骤时间线，不再重复渲染整段思考块', () => {
    render(<MessageBubble message={{ ...base, steps: STEPS }} />);
    expect(screen.getByTestId('step-timeline')).toBeInTheDocument();
    expect(screen.queryByTestId('reasoning-block')).toBeNull();
  });

  it('旧消息无 steps 时仍走 ReasoningBlock 回退', () => {
    render(<MessageBubble message={base} />);
    expect(screen.getByTestId('reasoning-block')).toBeInTheDocument();
  });
});
