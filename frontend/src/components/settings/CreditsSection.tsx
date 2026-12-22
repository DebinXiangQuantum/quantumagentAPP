/**
 * CreditsSection.tsx —— 平台积分（点数）计费（v1.13，模仿中转站按量计费）。
 *
 * 职责：
 *  - 显示当前租户余额 + 定价表（对话/CPU/GPU/真机）=（GET /me/credits）；
 *  - 仪表盘面板（CreditsDashboard）：KPI 卡片 + 趋势/分布/排行图表；
 *  - 显示最近账本（charge 消费 / topup 充值）；
 *  - admin 追加「全部租户余额总览」+ 给指定租户充值（GET /admin/credits、POST …/topup）；
 *  - 对话按模型分别显示倍率（全局 × 模型），admin 可逐个调整
 *    （PUT /admin/credits/model-multiplier），立即生效。
 * 失败行为：加载/充值/改倍率失败 → 分区内联错误条，不影响其它分区。
 */
import { useCallback, useEffect, useState } from 'react';
import { getApi } from '../../api';
import { useTranslate } from '../../i18n';
import type { AdminCredits, MyCredits } from '../../types/domain';
import { CreditsDashboard } from './CreditsDashboard';

function fmt(n: number): string {
  return (Math.round(n * 1000) / 1000).toLocaleString('zh-CN');
}

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

export function CreditsSection({ admin = false }: { admin?: boolean }): JSX.Element {
  const t = useTranslate();
  const [mine, setMine] = useState<MyCredits | null>(null);
  const [adminData, setAdminData] = useState<AdminCredits | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [topupFor, setTopupFor] = useState('');
  const [topupAmount, setTopupAmount] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [modelMultiplierInputs, setModelMultiplierInputs] = useState<Record<string, string>>({});
  const [savingModelRef, setSavingModelRef] = useState<string | null>(null);
  const [modelMultiplierNotice, setModelMultiplierNotice] = useState<string | null>(null);
  /** 积分页两个视图：消耗分析 / 倍率与单价。 */
  const [view, setView] = useState<'usage' | 'pricing'>('usage');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const mineData = await getApi().getMyCredits();
      setMine(mineData);
      setModelMultiplierInputs(
        Object.fromEntries(
          Object.entries(mineData.pricing.model_multipliers ?? {}).map(([ref, value]) => [ref, String(value)]),
        ),
      );
      if (admin) {
        const data = await getApi().getAdminCredits();
        setAdminData(data);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [admin]);
  useEffect(() => { void load(); }, [load]);

  const topup = async (): Promise<void> => {
    const amount = Number(topupAmount);
    if (!topupFor.trim() || !Number.isFinite(amount) || amount <= 0) {
      setError(t('credits.topup.invalid'));
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await getApi().topupCredits(topupFor.trim(), amount);
      setNotice(t('credits.topup.done', { tenant: res.tenant_id, balance: fmt(res.balance) }));
      setTopupAmount('');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const saveModelMultiplier = async (ref: string): Promise<void> => {
    const value = Number(modelMultiplierInputs[ref]);
    if (!Number.isFinite(value) || value < 0 || value > 1000) {
      setError(t('credits.modelRates.invalid'));
      return;
    }
    setSavingModelRef(ref);
    setError(null);
    setModelMultiplierNotice(null);
    try {
      const res = await getApi().updateCreditsModelMultiplier(ref, value);
      setAdminData((prev) => prev ? { ...prev, pricing: res.pricing } : prev);
      setMine((prev) => prev ? { ...prev, pricing: res.pricing } : prev);
      setModelMultiplierInputs((prev) => ({ ...prev, [ref]: String(res.multiplier) }));
      setModelMultiplierNotice(t('credits.modelRates.done', { ref, multiplier: fmt(res.multiplier) }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingModelRef(null);
    }
  };

  const pricing = mine?.pricing;

  return (
    <section className="settings-section" data-testid="credits-section">
      <header className="settings-section__header">
        <h3 className="settings-section__title">{t('credits.title')}</h3>
      </header>

      {loading ? <p className="settings-hint">{t('credits.loading')}</p> : null}
      {error ? <div className="settings-inline-error" role="alert">{error}</div> : null}

      <div className="credits-view-tabs" role="tablist" aria-label={t('credits.title')}>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'usage'}
          className={`credits-view-tab${view === 'usage' ? ' credits-view-tab--active' : ''}`}
          data-testid="credits-tab-usage"
          onClick={() => setView('usage')}
        >
          <span className="credits-view-tab__icon credits-view-tab__icon--usage" aria-hidden="true">Σ</span>
          <span className="credits-view-tab__text">
            <strong>{t('credits.tab.usage')}</strong>
            <small>{t('credits.tab.usageHint')}</small>
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'pricing'}
          className={`credits-view-tab${view === 'pricing' ? ' credits-view-tab--active' : ''}`}
          data-testid="credits-tab-pricing"
          onClick={() => setView('pricing')}
        >
          <span className="credits-view-tab__icon credits-view-tab__icon--pricing" aria-hidden="true">×</span>
          <span className="credits-view-tab__text">
            <strong>{t('credits.tab.pricing')}</strong>
            <small>{t('credits.tab.pricingHint')}</small>
          </span>
        </button>
      </div>

      <div className="credits-view-panel" data-testid="credits-view-panel">
      {view === 'usage' ? (
        <>
          {mine ? <CreditsDashboard mine={mine} /> : null}
        </>
      ) : (
        <>
      {pricing ? (
        <>
          <section className="credits-pricing" data-testid="credits-pricing">
            <header className="credits-pricing__header">
              <h4 className="credits-pricing__title">{t('credits.pricing.title')}</h4>
              <span className="credits-pricing__note">{t('credits.pricing.note')}</span>
            </header>
            <div className="credits-pricing__grid">
              <div className="credits-price-card credits-price-card--chat">
                <span className="credits-price-card__icon" aria-hidden="true">✦</span>
                <span className="credits-price-card__label">{t('credits.price.chat')}</span>
                <span className="credits-price-card__value mono">
                  {pricing.points_per_1k_tokens} <small>{t('credits.pricing.unit.tokens')}</small>
                </span>
              </div>
              <div className="credits-price-card credits-price-card--cpu">
                <span className="credits-price-card__icon" aria-hidden="true">▣</span>
                <span className="credits-price-card__label">{t('credits.price.cpu')}</span>
                <span className="credits-price-card__value mono">
                  {pricing.points_per_cpu_second} <small>{t('credits.pricing.unit.second')}</small>
                </span>
              </div>
              <div className="credits-price-card credits-price-card--gpu">
                <span className="credits-price-card__icon" aria-hidden="true">◇</span>
                <span className="credits-price-card__label">{t('credits.price.gpu')}</span>
                <span className="credits-price-card__value mono">
                  {pricing.points_per_gpu_second} <small>{t('credits.pricing.unit.second')}</small>
                </span>
              </div>
              <div className="credits-price-card credits-price-card--qpu">
                <span className="credits-price-card__icon" aria-hidden="true">◎</span>
                <span className="credits-price-card__label">{t('credits.price.qpu')}</span>
                <span className="credits-price-card__value mono">
                  {pricing.points_per_qpu_shot} <small>{t('credits.pricing.unit.shot')}</small>
                </span>
              </div>
              <div className="credits-price-card credits-price-card--qpu-min">
                <span className="credits-price-card__icon" aria-hidden="true">⌁</span>
                <span className="credits-price-card__label">{t('credits.price.qpuMin')}</span>
                <span className="credits-price-card__value mono">
                  {pricing.min_qpu_charge} <small>{t('credits.pricing.unit.run')}</small>
                </span>
              </div>
              <div
                className="credits-price-card credits-price-card--multiplier"
                data-testid="credits-price-multiplier"
              >
                <span className="credits-price-card__icon" aria-hidden="true">×</span>
                <span className="credits-price-card__label">{t('credits.price.multiplier')}</span>
                <span className="credits-price-card__value mono">{fmt(pricing.multiplier)}×</span>
              </div>
            </div>
          </section>

          <section className="credits-model-rates" data-testid="credits-model-rates">
            <header className="credits-model-rates__header">
              <div>
                <h4 className="credits-model-rates__title">{t('credits.modelRates.title')}</h4>
                <p className="credits-model-rates__hint">{t('credits.modelRates.hint')}</p>
              </div>
              {admin ? <span className="settings-badge">{t('credits.modelRates.admin')}</span> : null}
            </header>

            {Object.keys(pricing.model_multipliers ?? {}).length === 0 ? (
              <p className="settings-hint">{t('credits.modelRates.none')}</p>
            ) : (
              <div className="credits-model-rates__grid">
                {Object.entries(pricing.model_multipliers ?? {}).map(([ref, multiplier]) => {
                  const effectivePrice = pricing.model_points_per_1k_tokens?.[ref]
                    ?? round6(pricing.points_per_1k_tokens * multiplier);
                  return (
                    <article
                      className="credits-model-rate-card"
                      key={ref}
                      data-testid={`credits-model-rate-${ref}`}
                    >
                      <span className="credits-model-rate-card__ref mono">{ref}</span>
                      <span className="credits-model-rate-card__value mono">{fmt(multiplier)}×</span>
                      <span className="credits-model-rate-card__price mono">
                        {fmt(effectivePrice)} <small>{t('credits.pricing.unit.tokens')}</small>
                      </span>
                      {admin ? (
                        <div className="credits-model-rate-card__edit">
                          <input
                            className="input mono credits-model-rate-card__input"
                            type="number"
                            min="0"
                            max="1000"
                            step="0.1"
                            aria-label={`${t('credits.modelRates.title')} ${ref}`}
                            data-testid={`credits-model-multiplier-input-${ref}`}
                            value={modelMultiplierInputs[ref] ?? String(multiplier)}
                            onChange={(e) => setModelMultiplierInputs((prev) => ({ ...prev, [ref]: e.target.value }))}
                          />
                          <button
                            type="button"
                            className="btn btn--primary btn--sm credits-model-rate-card__save"
                            data-testid={`credits-model-multiplier-submit-${ref}`}
                            disabled={savingModelRef === ref}
                            onClick={() => void saveModelMultiplier(ref)}
                          >
                            {savingModelRef === ref ? t('credits.modelRates.saving') : t('credits.modelRates.save')}
                          </button>
                        </div>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}
            {modelMultiplierNotice ? (
              <p className="settings-hint" data-testid="credits-model-multiplier-notice">{modelMultiplierNotice}</p>
            ) : null}
          </section>
        </>
      ) : null}

      {admin && adminData ? (
        <div className="credits-admin" data-testid="credits-admin">
          <h4 className="settings-form__title">{t('credits.admin.title')}</h4>

          <table className="settings-table" data-testid="credits-admin-table">
            <thead>
              <tr>
                <th>{t('credits.col.tenant')}</th>
                <th>{t('credits.col.role')}</th>
                <th>{t('credits.col.balance')}</th>
              </tr>
            </thead>
            <tbody>
              {adminData.tenants.map((row) => (
                <tr key={row.tenant_id} data-testid={`credits-tenant-${row.tenant_id}`}>
                  <td className="mono">{row.name} <span className="nodes-id mono">{row.tenant_id}</span></td>
                  <td>{row.role}</td>
                  <td className="mono">{fmt(row.balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <form
            className="settings-form credits-topup-form"
            data-testid="credits-topup-form"
            onSubmit={(e) => { e.preventDefault(); void topup(); }}
          >
            <div className="settings-form__grid">
              <label className="settings-field">
                <span className="settings-field__label">{t('credits.topup.tenant')}</span>
                <input className="input mono" data-testid="credits-topup-tenant"
                  value={topupFor} onChange={(e) => setTopupFor(e.target.value)} placeholder="demo" />
              </label>
              <label className="settings-field">
                <span className="settings-field__label">{t('credits.topup.amount')}</span>
                <input className="input mono" data-testid="credits-topup-amount"
                  value={topupAmount} onChange={(e) => setTopupAmount(e.target.value)} placeholder="100" />
              </label>
            </div>
            {notice ? <p className="settings-hint" data-testid="credits-topup-notice">{notice}</p> : null}
            <div className="settings-form__actions">
              <button type="submit" className="btn btn--primary btn--sm"
                data-testid="credits-topup-submit" disabled={saving}>
                {saving ? t('credits.saving') : t('credits.topup.submit')}
              </button>
            </div>
          </form>
        </div>
      ) : null}
        </>
      )}
      </div>
    </section>
  );
}
