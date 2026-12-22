/** CreditsSection：余额/定价/账本 + admin 总览与充值（/me/credits、/admin/credits，fakeApi 驱动）。 */
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { setApi } from '../../api';
import { createFakeApi } from '../../test/fakeApi';
import { CreditsSection } from './CreditsSection';

describe('CreditsSection', () => {
  beforeEach(() => { setApi(createFakeApi()); });

  it('普通用户：两个视图卡片可切换，余额与定价表分别可见', async () => {
    render(<CreditsSection />);
    expect(screen.getByTestId('credits-view-panel')).toBeInTheDocument();
    const bal = await screen.findByTestId('credits-balance');
    expect(bal.textContent).toContain('1,000');
    expect(screen.queryByTestId('credits-pricing')).toBeNull();

    fireEvent.click(screen.getByTestId('credits-tab-pricing'));
    expect(await screen.findByTestId('credits-pricing')).toBeInTheDocument();
    expect(screen.getByTestId('credits-model-rates')).toBeInTheDocument();
    expect(screen.getByTestId('credits-model-rate-glm-5.3-flash').textContent).toContain('0.6×');
    expect(screen.getByTestId('credits-tab-pricing')).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByTestId('credits-tab-usage'));
    expect(screen.getByTestId('credits-dashboard')).toBeInTheDocument();
    // admin 分区不应出现
    expect(screen.queryByTestId('credits-admin')).toBeNull();
  });

  it('管理员：可按 AI 调整对话倍率并立即影响模型单价', async () => {
    setApi(createFakeApi({ tenantRole: 'admin' }));
    render(<CreditsSection admin />);
    fireEvent.click(screen.getByTestId('credits-tab-pricing'));
    const input = await screen.findByTestId('credits-model-multiplier-input-glm-5.3');
    expect((input as HTMLInputElement).value).toBe('1');

    fireEvent.change(input, { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('credits-model-multiplier-submit-glm-5.3'));

    const notice = await screen.findByTestId('credits-model-multiplier-notice');
    expect(notice.textContent).toContain('2');
    const card = screen.getByTestId('credits-model-rate-glm-5.3');
    expect(card.textContent).toContain('2×');
    expect(card.textContent).toContain('2 / 1k tokens');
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
    // v1.78：账本已移到独立「使用日志」页，积分页不再显示
    expect(screen.queryByTestId('credits-ledger')).toBeNull();
  });

  it('v1.75/1.76：积分余额与积分消耗分开；消耗面板可切换分布/排行/柱状图面积图', async () => {
    const api = createFakeApi();
    const base = api.getMyCredits.bind(api);
    api.getMyCredits = async () => {
      const res = await base();
      return {
        ...res,
        ledger: [
          { id: 'e1', ts: '2026-12-14T10:00:00', kind: 'chat', amount: -1.5, balance_after: 998.5 },
          { id: 'e2', ts: '2026-12-14T12:00:00', kind: 'compute', amount: -2.5, balance_after: 996 },
        ],
      };
    };
    setApi(api);
    render(<CreditsSection />);
    expect(await screen.findByTestId('credits-dashboard')).toBeInTheDocument();
    // v1.76：余额块含倍率，不再混入消耗 KPI
    expect(screen.getByTestId('credits-balance').textContent).toContain('1,000');
    expect(screen.getByTestId('credits-multiplier-inline')).toBeInTheDocument();
    expect(screen.getByTestId('credits-usage')).toBeInTheDocument();

    // 消耗分布卡片：默认柱状图，可切面积图
    expect(screen.getByTestId('credits-usage-chart').querySelector('svg')).not.toBeNull();
    fireEvent.click(screen.getByTestId('credits-dist-mode-area'));
    expect(screen.getByTestId('credits-usage-chart').querySelector('svg')).not.toBeNull();

    fireEvent.click(screen.getByTestId('credits-dash-tab-kinds'));
    expect(screen.getByTestId('credits-analysis').textContent).toContain('算力');

    fireEvent.click(screen.getByTestId('credits-dash-tab-rank'));
    expect(screen.getByTestId('credits-analysis').textContent).toContain('2.5');

    fireEvent.click(screen.getByTestId('credits-dash-tab-trend'));
    expect(screen.getByTestId('credits-analysis').querySelector('svg')).not.toBeNull();
  });

  it('管理员：显示全部租户总览并可充值', async () => {
    setApi(createFakeApi({ tenantRole: 'admin' }));
    render(<CreditsSection admin />);
    fireEvent.click(screen.getByTestId('credits-tab-pricing'));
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
