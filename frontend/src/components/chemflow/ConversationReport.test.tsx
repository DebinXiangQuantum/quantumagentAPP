/** ConversationReport：从对话分子卡片进入的计算报告页。 */
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ConversationReport } from './ConversationReport';
import type { Message } from '../../types/domain';

vi.mock('../molecule-studio/components/viewer/Molecule3DViewer', () => ({
  Molecule3DViewer: ({ label }: { label: string }) => <div data-testid="mock-3d-viewer">{label}</div>,
}));

const MESSAGES: Message[] = [
  {
    id: 'm-1',
    conversation_id: 'c-32',
    role: 'assistant',
    content: '',
    agent_id: 'a',
    created_at: '2026-12-23T00:00:00Z',
    artifacts: [
      {
        id: 'a-code',
        type: 'code',
        title: 'CO2 RHF/STO-3G 能量计算',
        payload: { language: 'python', code: 'import qcl\nmol = qcl.Molecule("C 0 0 0; O 0 0 1.16", "sto-3g")' },
      },
    ],
  },
  {
    id: 'm-2',
    conversation_id: 'c-32',
    role: 'assistant',
    content: '',
    agent_id: 'a',
    created_at: '2026-12-23T00:01:00Z',
    artifacts: [
      {
        id: 'a-series',
        type: 'series',
        title: 'CO2 RHF/STO-3G 结果曲线',
        payload: {
          title: 'CO2 RHF/STO-3G', xLabel: 'system', yLabel: 'Ha',
          points: [
            { label: 'total energy', x: 1, y: -185.06469568222178 },
            { label: 'HOMO', x: 2, y: -0.3939789829572127 },
            { label: 'LUMO', x: 3, y: 0.3297777498933481 },
          ],
        },
      },
      {
        id: 'a-mol',
        type: 'molecule',
        title: 'CO2 RHF/STO-3G E=-185.064696 Ha',
        payload: {
          format: 'xyz',
          content: 'CO2\nC 0.0 0.0 0.0\nO -1.16 0.0 0.0\nO 1.16 0.0 0.0\n',
          label: 'CO2 RHF/STO-3G',
          energy_hartree: -185.06469568222178,
        },
      },
    ],
  },
];

vi.mock('../../api', () => ({
  getApi: () => ({
    getConversation: async () => ({ id: 'c-32', title: 'CO2 计算', messages: MESSAGES }),
  }),
}));

describe('ConversationReport', () => {
  it('展示会话中的 CO₂ 指标结果、分子卡片与关联代码', async () => {
    render(
      <ConversationReport
        focus={{ conversationId: 'c-32', messageId: 'm-2', artifactId: 'a-mol' }}
        onBackToPipeline={() => undefined}
      />,
    );
    expect(await screen.findByTestId('report-primary')).toBeInTheDocument();
    expect(screen.getByTestId('series-card')).toBeInTheDocument();
    expect(screen.getByTestId('series-results-table')).toBeInTheDocument();
    expect(screen.getByTestId('molecule-card')).toBeInTheDocument();
    expect(screen.getByTestId('mock-3d-viewer')).toBeInTheDocument();
    expect(screen.getAllByTestId('code-card').length).toBeGreaterThan(0);
    expect(screen.queryByText('原始数据（未注册的渲染器）')).toBeNull();
    expect(screen.queryByTestId('series-card-report')).toBeNull();
  });
});

describe('dedupeReportGroups', () => {
  it('同一计算的多次重复只保留信息最完整的一条', async () => {
    const { dedupeReportGroups } = await import('./ConversationReport');
    const metric = {
      title: 'HCl RHF/STO-3G 计算结果',
      payload: { title: 'HCl', xLabel: 'system', yLabel: 'Ha', points: [
        { label: 'total energy', x: 1, y: -455.134809702157 },
        { label: 'HOMO', x: 2, y: -0.423180436 },
      ] },
    };
    const groups = [
      { conversationId: 'c-1', messageId: 'm-1', title: 'HCl 氯化氢', artifacts: [{ id: 'a-1', type: 'molecule', title: 'HCl 氯化氢', payload: {} }] },
      { conversationId: 'c-1', messageId: 'm-2', title: 'HCl', artifacts: [{ id: 'a-2', type: 'result', title: 'HCl 计算结果', payload: { metrics: [{ label: 'E', value: -455.13 }] } }] },
      { conversationId: 'c-1', messageId: 'm-3', title: 'HCl RHF/STO-3G 计算结果', artifacts: [{ id: 'a-3', type: 'series', ...metric }] },
      { conversationId: 'c-2', messageId: 'm-4', title: 'H₂ (氢气分子)', artifacts: [{ id: 'a-4', type: 'molecule', title: 'H₂ (氢气分子)', payload: {} }] },
      { conversationId: 'c-2', messageId: 'm-5', title: 'h2', artifacts: [{ id: 'a-5', type: 'molecule', title: 'h2', payload: {} }] },
    ];
    const result = dedupeReportGroups(groups);
    expect(result).toHaveLength(2);
    expect(result[0].messageId).toBe('m-3');
    expect(result[1].messageId).toBe('m-5');
  });
});
