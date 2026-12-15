/**
 * CreditsSection.tsx —— 平台积分（点数）计费（v1.13，模仿中转站按量计费）。
 *
 * 职责：
 *  - 显示当前租户余额 + 定价表（对话/CPU/GPU/真机）=（GET /me/credits）；
 *  - 显示最近账本（charge 消费 / topup 充值）；
 *  - admin 追加「全部租户余额总览」+ 给指定租户充值（GET /admin/credits、POST …/topup）；
 *  - admin 可随时调整全局积分使用倍率（PUT /admin/credits/multiplier），
 *    定价表与后续扣费立即按新倍率生效。
 * 失败行为：加载/充值/改倍率失败 → 分区内联错误条，不影响其它分区。
 */
import { useCallback, useEffect, useState } from 'react';
import { getApi } from '../../api';
import { useTranslate } from '../../i18n';
import type { AdminCredits, MyCredits } from '../../types/domain';
import { CreditsUsageChart } from './CreditsUsageChart';

function fmt(n: number): string {
  return (Math.round(n * 1000) / 1000).toLocaleString('zh-CN');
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
  const [multiplierInput, setMultiplierInput] = useState('');
  const [savingMultiplier, setSavingMultiplier] = useState(false);
  const [multiplierNotice, setMultiplierNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setMine(await getApi().getMyCredits());
      if (admin) {
        const data = await getApi().getAdminCredits();
        setAdminData(data);
        setMultiplierInput(String(data.pricing.multiplier));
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

  const saveMultiplier = async (): Promise<void> => {
    const multiplier = Number(multiplierInput);
    if (!Number.isFinite(multiplier) || multiplier < 0 || multiplier > 1000) {
      setError(t('credits.multiplier.invalid'));
      return;
    }
    setSavingMultiplier(true);
    setError(null);
    setMultiplierNotice(null);
    try {
      const res = await getApi().updateCreditsMultiplier(multiplier);
      setAdminData((prev) => prev ? { ...prev, pricing: res.pricing } : prev);
      setMine((prev) => prev ? { ...prev, pricing: res.pricing } : prev);
      setMultiplierInput(String(res.pricing.multiplier));
      setMultiplierNotice(t('credits.multiplier.done', { multiplier: fmt(res.pricing.multiplier) }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingMultiplier(false);
    }
  };

  const pricing = mine?.pricing;
  const consumed = mine
    ? mine.ledger.filter((e) => e.amount < 0).reduce((sum, e) => sum + Math.abs(e.amount), 0)
    : 0;
  const topped = mine
    ? mine.ledger.filter((e) => e.amount > 0).reduce((sum, e) => sum + e.amount, 0)
    : 0;

  return (
    <section className="settings-section" data-testid="credits-section">
      <header className="settings-section__header">
        <h3 className="settings-section__title">{t('credits.title')}</h3>
      </header>

      {loading ? <p className="settings-hint">{t('credits.loading')}</p> : null}
      {error ? <div className="settings-inline-error" role="alert">{error}</div> : null}

      {mine ? (
        <div className="credits-balance" data-testid="credits-balance">
          <span className="credits-balance__label">{t('credits.balance')}</span>
          <span className="credits-balance__amount mono">
            {fmt(mine.balance)} {pricing?.currency ?? '积分'}
          </span>
        </div>
      ) : null}

      {mine ? (
        <div className="credits-usage" data-testid="credits-usage">
          <span className="credits-usage__title">{t('credits.usage.title')}</span>
          <span className="credits-usage__item">
            {t('credits.usage.consumed')}: <b className="mono credits-neg">{fmt(consumed)}</b>
          </span>
          <span className="credits-usage__item">
            {t('credits.usage.topped')}: <b className="mono credits-pos">{fmt(topped)}</b>
          </span>
          {pricing ? (
            <span className="credits-usage__item" data-testid="credits-multiplier-inline">
              {t('credits.multiplier.label')}: <b className="mono">{fmt(pricing.multiplier)}×</b>
            </span>
          ) : null}
        </div>
      ) : null}

      {mine ? <CreditsUsageChart ledger={mine.ledger} /> : null}

      {pricing ? (
        <table className="settings-table credits-pricing" data-testid="credits-pricing">
          <thead>
            <tr>
              <th>{t('credits.col.item')}</th>
              <th>{t('credits.col.price')}</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>{t('credits.price.chat')}</td><td className="mono">{pricing.points_per_1k_tokens} / 1k tokens</td></tr>
            <tr><td>{t('credits.price.cpu')}</td><td className="mono">{pricing.points_per_cpu_second} / s</td></tr>
            <tr><td>{t('credits.price.gpu')}</td><td className="mono">{pricing.points_per_gpu_second} / s</td></tr>
            <tr><td>{t('credits.price.qpu')}</td><td className="mono">{pricing.points_per_qpu_shot} / shot</td></tr>
            <tr><td>{t('credits.price.qpuMin')}</td><td className="mono">{pricing.min_qpu_charge} / 次</td></tr>
            <tr data-testid="credits-price-multiplier">
              <td>{t('credits.price.multiplier')}</td>
              <td className="mono">{fmt(pricing.multiplier)}×</td>
            </tr>
          </tbody>
        </table>
      ) : null}

      {mine && mine.ledger.length > 0 ? (
        <table className="settings-table credits-ledger" data-testid="credits-ledger">
          <thead>
            <tr>
              <th>{t('credits.col.time')}</th>
              <th>{t('credits.col.kind')}</th>
              <th>{t('credits.col.amount')}</th>
              <th>{t('credits.col.after')}</th>
            </tr>
          </thead>
          <tbody>
            {mine.ledger.slice(0, 20).map((e) => (
              <tr key={e.id} data-testid={`credit-entry-${e.id}`}>
                <td className="mono truncate">{e.ts.replace('T', ' ').slice(0, 19)}</td>
                <td>{t(`credits.kind.${e.kind === 'topup' ? 'topup' : 'charge'}`)}</td>
                <td className={`mono ${e.amount >= 0 ? 'credits-pos' : 'credits-neg'}`}>
                  {e.amount >= 0 ? '+' : ''}{fmt(e.amount)}
                </td>
                <td className="mono">{fmt(e.balance_after)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : mine ? (
        <p className="settings-hint">{t('credits.ledger.empty')}</p>
      ) : null}

      {admin && adminData ? (
        <div className="credits-admin" data-testid="credits-admin">
          <h4 className="settings-form__title">{t('credits.admin.title')}</h4>

          <form
            className="settings-form credits-multiplier-form"
            data-testid="credits-multiplier-form"
            onSubmit={(e) => { e.preventDefault(); void saveMultiplier(); }}
          >
            <div className="settings-form__grid">
              <label className="settings-field">
                <span className="settings-field__label">{t('credits.multiplier.label')}</span>
                <input className="input mono" type="number" min="0" max="1000" step="0.1"
                  data-testid="credits-multiplier-input"
                  value={multiplierInput}
                  onChange={(e) => setMultiplierInput(e.target.value)} placeholder="1.0" />
                <span className="settings-hint">{t('credits.multiplier.hint')}</span>
              </label>
            </div>
            {multiplierNotice ? (
              <p className="settings-hint" data-testid="credits-multiplier-notice">{multiplierNotice}</p>
            ) : null}
            <div className="settings-form__actions">
              <button type="submit" className="btn btn--primary btn--sm"
                data-testid="credits-multiplier-submit" disabled={savingMultiplier}>
                {savingMultiplier ? t('credits.saving') : t('credits.multiplier.submit')}
              </button>
            </div>
          </form>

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
    </section>
  );
}
