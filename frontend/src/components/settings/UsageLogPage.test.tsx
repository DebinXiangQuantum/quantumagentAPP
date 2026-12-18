/** UsageLogPage：左侧导航「使用日志」独立页（账本表 + 筛选）。 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { setApi } from '../../api';
import { createFakeApi } from '../../test/fakeApi';
import { UsageLogPage } from './UsageLogPage';

function withLedger() {
  const api = createFakeApi();
  const base = api.getMyCredits.bind(api);
  api.getMyCredits = async () => {
    const res = await base();
    return {
      ...res,
      ledger: [
        { id: 'e1', ts: '2026-12-14T10:00:00', kind: 'chat', amount: -1.5, balance_after: 998.5 },
        { id: 'e2', ts: '2026-12-15T09:00:00', kind: 'topup', amount: 100, balance_after: 1096 },
      ],
    };
  };
  setApi(api);
}

describe('UsageLogPage 使用日志页', () => {
  beforeEach(() => {
    setApi(createFakeApi());
  });

  it('渲染账本表（时间/类型/变动/余额）', async () => {
    withLedger();
    render(<UsageLogPage />);
    expect(await screen.findByTestId('usage-log-table')).toBeInTheDocument();
    expect(screen.getByTestId('usage-log-entry-e1')).toBeInTheDocument();
    expect(screen.getByTestId('usage-log-entry-e2')).toBeInTheDocument();
  });

  it('按类型筛选：只看消费 / 只看充值', async () => {
    withLedger();
    render(<UsageLogPage />);
    await screen.findByTestId('usage-log-table');
    fireEvent.click(screen.getByTestId('usage-log-filter-charge'));
    expect(screen.getByTestId('usage-log-entry-e1')).toBeInTheDocument();
    expect(screen.queryByTestId('usage-log-entry-e2')).toBeNull();
    fireEvent.click(screen.getByTestId('usage-log-filter-topup'));
    expect(screen.queryByTestId('usage-log-entry-e1')).toBeNull();
    expect(screen.getByTestId('usage-log-entry-e2')).toBeInTheDocument();
  });

  it('搜索无结果时显示空态', async () => {
    withLedger();
    render(<UsageLogPage />);
    await screen.findByTestId('usage-log-table');
    fireEvent.change(screen.getByTestId('usage-log-search'), { target: { value: 'zzz-no-match' } });
    expect(screen.getByTestId('usage-log-empty')).toBeInTheDocument();
  });
});
