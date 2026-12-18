/**
 * CreditsDashboard.tsx —— 积分余额 + 积分消耗仪表盘（v1.75，v1.76 拆分为两块）。
 *
 * 职责：
 *  - 「积分余额」单独一块：当前余额 + 积分使用倍率（不混入消耗统计）；
 *  - 「积分消耗」按「模型调用分析」面板实现：
 *      · KPI 卡片组（消费次数 / 累计消耗 / 平均单次消费 / 最大单笔消费 / 累计充值）；
 *      · 「消耗分布」卡片：柱状图 ↔ 面积图 切换；
 *      · 「积分消耗分析」卡片：消耗趋势 / 消耗次数分布 / 消耗次数排行 三个 tab。
 *  - 数据全部来自 GET /me/credits 的 ledger（amount<0 视为消费）与 pricing。
 * Props 契约：{ mine: MyCredits }。
 */
import { useMemo, useState } from 'react';
import type { MyCredits } from '../../types/domain';
import { useTranslate } from '../../i18n';
import { CreditsUsageChart } from './CreditsUsageChart';

function fmt(n: number): string {
  return (Math.round(n * 1000) / 1000).toLocaleString('zh-CN');
}

type Tab = 'trend' | 'kinds' | 'rank';
type DistMode = 'area' | 'bar';

const KIND_KEYS: Record<string, string> = {
  chat: 'credits.dashboard.kind.chat',
  compute: 'credits.dashboard.kind.compute',
  task: 'credits.dashboard.kind.task',
  qpu: 'credits.dashboard.kind.qpu',
};

export function CreditsDashboard({ mine }: { mine: MyCredits }): JSX.Element {
  const t = useTranslate();
  const [tab, setTab] = useState<Tab>('trend');
  const [distMode, setDistMode] = useState<DistMode>('bar');

  const charges = useMemo(
    () => mine.ledger.filter((e) => e.amount < 0).slice().sort((a, b) => a.ts.localeCompare(b.ts)),
    [mine.ledger],
  );
  const consumed = charges.reduce((sum, e) => sum + Math.abs(e.amount), 0);
  const topped = mine.ledger.filter((e) => e.amount > 0).reduce((sum, e) => sum + e.amount, 0);
  const count = charges.length;
  const avg = count > 0 ? consumed / count : 0;
  const maxSingle = charges.reduce((m, e) => Math.max(m, Math.abs(e.amount)), 0);

  const byKind = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of charges) {
      const key = KIND_KEYS[e.kind] ? e.kind : 'other';
      map.set(key, (map.get(key) ?? 0) + Math.abs(e.amount));
    }
    return Array.from(map.entries())
      .map(([kind, amount]) => ({ kind, amount }))
      .sort((a, b) => b.amount - a.amount);
  }, [charges]);

  const ranked = useMemo(
    () => charges.slice().sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)).slice(0, 8),
    [charges],
  );

  const kindLabel = (kind: string): string =>
    t(KIND_KEYS[kind] ?? 'credits.dashboard.kind.other');

  return (
    <div className="credits-dash" data-testid="credits-dashboard">
      {/* —— 积分余额：单独一块（余额 + 倍率），不和消耗混在一起 —— */}
      <section className="credits-balance-panel" data-testid="credits-balance">
        <div className="credits-balance-panel__main">
          <span className="credits-kpi__label">{t('credits.balance')}</span>
          <span className="credits-balance-panel__value mono">
            {fmt(mine.balance)} <small>{mine.pricing.currency || t('credits.unit')}</small>
          </span>
          <span className="credits-kpi__hint">{t('credits.dashboard.balanceHint')}</span>
        </div>
        <div className="credits-balance-panel__meta">
          <span className="credits-balance-panel__stat" data-testid="credits-multiplier-inline">
            <span className="credits-kpi__label">{t('credits.multiplier.label')}</span>
            <b className="mono">{fmt(mine.pricing.multiplier)}×</b>
          </span>
        </div>
      </section>

      {/* —— 积分消耗：按「模型调用分析」面板实现 —— */}
      <section className="credits-consume" data-testid="credits-usage">
        <h4 className="credits-consume__title">{t('credits.consume.title')}</h4>

        <div className="credits-kpi">
          <div className="credits-kpi__card">
            <span className="credits-kpi__icon credits-kpi__icon--blue" aria-hidden="true">#</span>
            <span className="credits-kpi__label">{t('credits.chart.count')}</span>
            <span className="credits-kpi__value mono">{count}</span>
            <span className="credits-kpi__hint">{t('credits.dashboard.countHint')}</span>
          </div>
          <div className="credits-kpi__card">
            <span className="credits-kpi__icon credits-kpi__icon--teal" aria-hidden="true">Σ</span>
            <span className="credits-kpi__label">{t('credits.usage.consumed')}</span>
            <span className="credits-kpi__value mono credits-neg">{fmt(consumed)}</span>
            <span className="credits-kpi__hint">{t('credits.dashboard.consumedHint')}</span>
          </div>
          <div className="credits-kpi__card">
            <span className="credits-kpi__icon credits-kpi__icon--violet" aria-hidden="true">∅</span>
            <span className="credits-kpi__label">{t('credits.dashboard.avg')}</span>
            <span className="credits-kpi__value mono">{fmt(avg)}</span>
            <span className="credits-kpi__hint">{t('credits.dashboard.avgHint')}</span>
          </div>
          <div className="credits-kpi__card">
            <span className="credits-kpi__icon credits-kpi__icon--amber" aria-hidden="true">▲</span>
            <span className="credits-kpi__label">{t('credits.dashboard.max')}</span>
            <span className="credits-kpi__value mono">{fmt(maxSingle)}</span>
            <span className="credits-kpi__hint">{t('credits.dashboard.maxHint')}</span>
          </div>
          <div className="credits-kpi__card">
            <span className="credits-kpi__icon credits-kpi__icon--green" aria-hidden="true">+</span>
            <span className="credits-kpi__label">{t('credits.usage.topped')}</span>
            <span className="credits-kpi__value mono credits-pos">{fmt(topped)}</span>
            <span className="credits-kpi__hint">{t('credits.dashboard.toppedHint')}</span>
          </div>
        </div>

        {/* 消耗分布：柱状图 ↔ 面积图 */}
        <section className="credits-panel" data-testid="credits-usage-chart">
          <header className="credits-panel__header">
            <div className="credits-panel__heading">
              <h5 className="credits-panel__title">{t('credits.consume.distTitle')}</h5>
              <span className="credits-panel__total">
                {t('credits.consume.totalLabel')}: <b className="mono credits-neg">{fmt(consumed)}</b>
                <span className="credits-panel__sep">·</span>
                {t('credits.chart.count')}: <b className="mono">{count}</b>
              </span>
            </div>
            <div className="credits-panel__toggle" role="group">
              {(['bar', 'area'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`credits-panel__toggle-btn${distMode === m ? ' credits-panel__toggle-btn--active' : ''}`}
                  aria-pressed={distMode === m}
                  data-testid={`credits-dist-mode-${m}`}
                  onClick={() => setDistMode(m)}
                >
                  {t(`credits.dashboard.mode.${m}`)}
                </button>
              ))}
            </div>
          </header>
          {charges.length === 0 ? (
            <p className="settings-hint">{t('credits.chart.empty')}</p>
          ) : (
            <CreditsUsageChart ledger={mine.ledger} mode={distMode} embedded />
          )}
        </section>

        {/* 积分消耗分析：趋势 / 次数分布 / 次数排行 */}
        <section className="credits-panel" data-testid="credits-analysis">
          <header className="credits-panel__header">
            <div className="credits-panel__heading">
              <h5 className="credits-panel__title">{t('credits.dashboard.title')}</h5>
              <span className="credits-panel__total">
                {t('credits.consume.totalLabel')}: <b className="mono">{count}</b>
              </span>
            </div>
            <div className="credits-dash__tabs" role="tablist" aria-label={t('credits.dashboard.title')}>
              {(['trend', 'kinds', 'rank'] as const).map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  className={`credits-dash__tab${tab === id ? ' credits-dash__tab--active' : ''}`}
                  data-testid={`credits-dash-tab-${id}`}
                  onClick={() => setTab(id)}
                >
                  {t(`credits.dashboard.tab.${id}`)}
                </button>
              ))}
            </div>
          </header>

          {tab === 'trend' ? (
            charges.length === 0 ? (
              <p className="settings-hint">{t('credits.chart.empty')}</p>
            ) : (
              <CreditsUsageChart ledger={mine.ledger} mode="area" embedded />
            )
          ) : null}

          {tab === 'kinds' ? (
            byKind.length === 0 ? (
              <p className="settings-hint">{t('credits.dashboard.empty')}</p>
            ) : (
              <ul className="credits-dash__bars">
                {byKind.map((row) => {
                  const pct = consumed > 0 ? (row.amount / consumed) * 100 : 0;
                  return (
                    <li key={row.kind} className="credits-dash__bar-row">
                      <span className="credits-dash__bar-label">{kindLabel(row.kind)}</span>
                      <span className="credits-dash__bar-track">
                        <span
                          className="credits-dash__bar-fill"
                          style={{ width: `${Math.max(pct, 2)}%` }}
                        />
                      </span>
                      <span className="credits-dash__bar-value mono">
                        {fmt(row.amount)} · {Math.round(pct)}%
                      </span>
                    </li>
                  );
                })}
              </ul>
            )
          ) : null}

          {tab === 'rank' ? (
            ranked.length === 0 ? (
              <p className="settings-hint">{t('credits.dashboard.empty')}</p>
            ) : (
              <ol className="credits-dash__rank">
                {ranked.map((e, i) => (
                  <li key={e.id} className="credits-dash__rank-row">
                    <span className="credits-dash__rank-no mono">{i + 1}</span>
                    <span className="credits-dash__rank-kind">{kindLabel(e.kind)}</span>
                    <span className="credits-dash__rank-time mono">
                      {e.ts.replace('T', ' ').slice(5, 16)}
                    </span>
                    <span className="credits-dash__rank-amount mono credits-neg">
                      -{fmt(Math.abs(e.amount))}
                    </span>
                  </li>
                ))}
              </ol>
            )
          ) : null}
        </section>
      </section>
    </div>
  );
}
