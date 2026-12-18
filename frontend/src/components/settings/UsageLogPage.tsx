/**
 * UsageLogPage.tsx —— 左侧导航「使用日志」独立页面（v1.78）。
 *
 * 背景：原积分页底部的账本表独立成一页，从左侧导航直接进入。
 * 职责：拉取 GET /me/credits，展示账户积分变动日志（消费 / 充值）：
 *  - 顶部筛选条：关键字搜索 + 类型（全部 / 消费 / 充值）+ 统计小标签；
 *  - 下方日志表：时间 / 类型 / 变动 / 余额（最多 100 条）。
 * Props 契约：无 props（数据来自 api）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getApi } from '../../api';
import { useTranslate } from '../../i18n';
import type { CreditEntry, MyCredits } from '../../types/domain';

function fmt(n: number): string {
  return (Math.round(n * 1000) / 1000).toLocaleString('zh-CN');
}

type Filter = 'all' | 'charge' | 'topup';

export function UsageLogPage(): JSX.Element {
  const t = useTranslate();
  const [mine, setMine] = useState<MyCredits | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setMine(await getApi().getMyCredits());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const ledger = mine?.ledger ?? [];
  const consumed = ledger.filter((e) => e.amount < 0).reduce((s, e) => s + Math.abs(e.amount), 0);
  const topped = ledger.filter((e) => e.amount > 0).reduce((s, e) => s + e.amount, 0);

  const kindLabel = (e: CreditEntry): string =>
    t(`credits.kind.${e.kind === 'topup' ? 'topup' : 'charge'}`);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return ledger.filter((e) => {
      if (filter === 'charge' && !(e.amount < 0)) return false;
      if (filter === 'topup' && !(e.amount > 0)) return false;
      if (!q) return true;
      return (
        e.ts.toLowerCase().includes(q) ||
        kindLabel(e).toLowerCase().includes(q) ||
        e.kind.toLowerCase().includes(q)
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ledger, filter, query, t]);

  return (
    <section className="settings-page" data-testid="usage-log-page" aria-label={t('usageLog.title')}>
      <div className="settings-page__inner">
        <div className="usage-log__filters" data-testid="usage-log-filters">
          <div className="usage-log__bar">
            <input
              className="input usage-log__search"
              data-testid="usage-log-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('usageLog.search')}
              aria-label={t('usageLog.search')}
            />
            <div className="usage-log__types" role="group" aria-label={t('usageLog.title')}>
              {(['all', 'charge', 'topup'] as const).map((id) => (
                <button
                  key={id}
                  type="button"
                  className={`usage-log__type${filter === id ? ' usage-log__type--active' : ''}`}
                  aria-pressed={filter === id}
                  data-testid={`usage-log-filter-${id}`}
                  onClick={() => setFilter(id)}
                >
                  {t(`usageLog.filter.${id}`)}
                </button>
              ))}
            </div>
          </div>
          <div className="usage-log__chips">
            <span className="usage-log__chip">
              {t('usageLog.count')}: <b className="mono">{ledger.length}</b>
            </span>
            <span className="usage-log__chip">
              {t('credits.usage.consumed')}: <b className="mono credits-neg">{fmt(consumed)}</b>
            </span>
            <span className="usage-log__chip">
              {t('credits.usage.topped')}: <b className="mono credits-pos">{fmt(topped)}</b>
            </span>
          </div>
        </div>

        {loading ? <p className="settings-hint">{t('credits.loading')}</p> : null}
        {error ? <div className="settings-inline-error" role="alert">{error}</div> : null}

        {mine ? (
          rows.length > 0 ? (
            <div className="usage-log__panel">
              <table className="settings-table usage-log__table" data-testid="usage-log-table">
                <thead>
                  <tr>
                    <th>{t('credits.col.time')}</th>
                    <th>{t('credits.col.kind')}</th>
                    <th>{t('credits.col.amount')}</th>
                    <th>{t('credits.col.after')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 100).map((e) => (
                    <tr key={e.id} data-testid={`usage-log-entry-${e.id}`}>
                      <td className="mono">{e.ts.replace('T', ' ').slice(0, 19)}</td>
                      <td>{kindLabel(e)}</td>
                      <td className={`mono ${e.amount >= 0 ? 'credits-pos' : 'credits-neg'}`}>
                        {e.amount >= 0 ? '+' : ''}{fmt(e.amount)}
                      </td>
                      <td className="mono">{fmt(e.balance_after)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="settings-hint" data-testid="usage-log-empty">{t('usageLog.empty')}</p>
          )
        ) : null}
      </div>
    </section>
  );
}
