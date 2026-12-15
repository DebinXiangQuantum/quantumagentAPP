/** CreditsSection：余额/定价/账本 + admin 总览与充值（/me/credits、/admin/credits，fakeApi 驱动）。 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { setApi } from '../../api';
import { createFakeApi } from '../../test/fakeApi';
import { CreditsSection } from './CreditsSection';

describe('CreditsSection', () => {
  beforeEach(() => { setApi(createFakeApi()); });

  it('普通用户：显示余额与定价表', async () => {
    render(<CreditsSection />);
    const bal = await screen.findByTestId('credits-balance');
    expect(bal.textContent).toContain('1,000');
    expect(await screen.findByTestId('credits-pricing')).toBeInTheDocument();
    // admin 分区不应出现
    expect(screen.queryByTestId('credits-admin')).toBeNull();
  });

  it('管理员：可随时调整积分使用倍率并立即影响定价表', async () => {
    setApi(createFakeApi({ tenantRole: 'admin' }));
    render(<CreditsSection admin />);
    const input = await screen.findByTestId('credits-multiplier-input');
    expect((input as HTMLInputElement).value).toBe('1');

    fireEvent.change(input, { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('credits-multiplier-submit'));

    const notice = await screen.findByTestId('credits-multiplier-notice');
    expect(notice.textContent).toContain('2');
    expect(screen.getByTestId('credits-price-multiplier').textContent).toContain('2');
    expect(screen.getByTestId('credits-pricing').textContent).toContain('2 / 1k tokens');
  });

  it('有消费账本时渲染积分消耗折线图（累计趋势）', async () => {
    const api = createFakeApi();
    const base = api.getMyCredits.bind(api);
    api.getMyCredits = async () => {
      const res = await base();
      return {
        ...res,
        ledger: [
          { id: 'e1', ts: '2026-12-14T10:00:00', kind: 'chat', amount: -1.5, balance_after: 998.5 },
          { id: 'e2', ts: '2026-12-14T12:00:00', kind: 'compute', amount: -2.5, balance_after: 996 },
          { id: 'e3', ts: '2026-12-15T09:00:00', kind: 'topup', amount: 100, balance_after: 1096 },
        ],
      };
    };
    setApi(api);
    render(<CreditsSection />);
    const chart = await screen.findByTestId('credits-usage-chart');
    expect(chart.querySelector('svg')).not.toBeNull();
    expect(chart.textContent).toContain('4');
    expect(chart.textContent).toContain('消费次数');
  });

  it('管理员：显示全部租户总览并可充值', async () => {
    setApi(createFakeApi({ tenantRole: 'admin' }));
    render(<CreditsSection admin />);
    const table = await screen.findByTestId('credits-admin-table');
    expect(table.textContent).toContain('other');

    fireEvent.change(screen.getByTestId('credits-topup-tenant'), { target: { value: 'other' } });
    fireEvent.change(screen.getByTestId('credits-topup-amount'), { target: { value: '50' } });
    fireEvent.click(screen.getByTestId('credits-topup-submit'));

    const notice = await screen.findByTestId('credits-topup-notice');
    expect(notice.textContent).toContain('other');
    expect(screen.getByTestId('credits-tenant-other').textContent).toContain('1,050');
  });
});
