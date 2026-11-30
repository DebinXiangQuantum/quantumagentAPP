/**
 * MyChannelsSection.tsx —— 普通用户的「我的 API Key（私有渠道）」（v1.11）。
 *
 * 与 admin 的 `ChannelsSection`（管理全局渠道）不同：本分区只管理**当前租户
 * 自己的**私有渠道（`/me/models`），其他用户与官方管理员都看不到、也改不了；
 * 官方全局渠道仍可在输入区模型下拉中使用（只读）。
 * 失败行为：加载/保存失败内联错误；密钥只写不回显（留空 = 不修改）。
 */
import { useCallback, useEffect, useState } from 'react';
import { getApi } from '../../api';
import { useTranslate } from '../../i18n';
import type { MyChannel, MyChannelInput } from '../../types/domain';

const PROVIDERS = ['openai', 'anthropic'] as const;

const PRESETS: Array<{ id: string; label: string; provider: 'openai' | 'anthropic'; base_url: string; model: string }> = [
  { id: '', label: '—', provider: 'openai', base_url: '', model: '' },
  { id: 'glm', label: 'GLM（智谱）', provider: 'openai', base_url: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.6' },
  { id: 'openai', label: 'OpenAI', provider: 'openai', base_url: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'deepseek', label: 'DeepSeek', provider: 'openai', base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'qwen', label: 'Qwen（DashScope）', provider: 'openai', base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { id: 'anthropic', label: 'Anthropic', provider: 'anthropic', base_url: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-5' },
];

interface Draft {
  ref: string; provider: 'openai' | 'anthropic'; model: string; base_url: string;
  api_key_env: string; api_key_inline: string; default_thinking: string; timeout_seconds: string;
}

const EMPTY: Draft = {
  ref: '', provider: 'openai', model: '', base_url: '', api_key_env: '',
  api_key_inline: '', default_thinking: 'high', timeout_seconds: '120',
};

function draftOf(c: MyChannel): Draft {
  return {
    ref: c.ref, provider: c.provider === 'anthropic' ? 'anthropic' : 'openai',
    model: c.model, base_url: c.base_url ?? '', api_key_env: c.api_key_env ?? '',
    api_key_inline: '', default_thinking: c.default_thinking, timeout_seconds: String(c.timeout_seconds),
  };
}

export function MyChannelsSection(): JSX.Element {
  const t = useTranslate();
  const [channels, setChannels] = useState<MyChannel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editing, setEditing] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [armed, setArmed] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await getApi().listMyModels();
      setChannels(Array.isArray(res.models) ? res.models : []);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async (): Promise<void> => {
    if (!draft) return;
    if (!draft.ref.trim() || !draft.model.trim() || !draft.base_url.trim()) {
      setSaveError(t('myChannels.errorRequired')); return;
    }
    const input: MyChannelInput = {
      provider: draft.provider, model: draft.model.trim(), base_url: draft.base_url.trim(),
      api_key_env: draft.api_key_env.trim() || null,
      api_key_inline: draft.api_key_inline || null,
      default_thinking: draft.default_thinking, timeout_seconds: Number(draft.timeout_seconds) || 120,
    };
    setSaving(true); setSaveError(null);
    try {
      await getApi().putMyModel(draft.ref.trim(), input);
      setDraft(null); await load();
    } catch (e) { setSaveError(e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  };

  const remove = async (c: MyChannel): Promise<void> => {
    if (armed !== c.ref) { setArmed(c.ref); return; }
    setArmed(null);
    try { await getApi().deleteMyModel(c.ref); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  const set = (patch: Partial<Draft>): void => setDraft((d) => (d ? { ...d, ...patch } : d));

  return (
    <section className="settings-section" data-testid="my-channels-section">
      <header className="settings-section__header">
        <h3 className="settings-section__title settings-section__title--row">
          {t('myChannels.title')}
          <button type="button" className="btn btn--sm" data-testid="my-channel-new"
            onClick={() => { setDraft({ ...EMPTY }); setEditing(false); setSaveError(null); }}>
            + {t('settings.channels.new')}
          </button>
        </h3>
        <p className="settings-section__desc">{t('myChannels.hint')}</p>
      </header>

      {loading ? <p className="settings-hint">{t('myChannels.loading')}</p> : null}
      {error ? <div className="settings-inline-error" role="alert">{error}</div> : null}
      {!loading && channels.length === 0 ? <p className="settings-hint">{t('myChannels.empty')}</p> : null}

      {channels.length > 0 ? (
        <div className="channel-table-scroll">
          <table className="channel-table">
            <thead>
              <tr>
                <th>{t('form.ref')}</th><th>{t('form.provider')}</th><th>{t('form.model')}</th>
                <th>{t('form.baseUrl')}</th><th>{t('settings.channels.keySet')}</th><th />
              </tr>
            </thead>
            <tbody>
              {channels.map((c) => (
                <tr key={c.ref} data-testid={`my-channel-row-${c.ref}`}>
                  <td className="mono">{c.ref}</td>
                  <td className="mono">{c.provider}</td>
                  <td className="mono">{c.model}</td>
                  <td className="mono truncate">{c.base_url ?? '—'}</td>
                  <td className={c.has_api_key ? 'channel-key--set' : 'channel-key--unset'}>
                    {c.has_api_key ? `√ ${t('settings.channels.keySet')}` : t('settings.channels.keyUnset')}
                  </td>
                  <td className="channel-actions">
                    <button type="button" className="btn btn--sm" data-testid={`my-channel-edit-${c.ref}`}
                      onClick={() => { setDraft(draftOf(c)); setEditing(true); setSaveError(null); }}>
                      {t('settings.channels.edit')}
                    </button>
                    <button type="button" className={`btn btn--sm${armed === c.ref ? ' btn--danger' : ''}`}
                      data-testid={`my-channel-delete-${c.ref}`} onClick={() => void remove(c)}>
                      {armed === c.ref ? t('nodes.action.confirmDelete') : t('settings.channels.delete')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {draft ? (
        <form className="channel-form" data-testid="my-channel-form"
          onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <div className="settings-row">
            <div className="settings-field">
              <label className="settings-field__label">{t('form.preset')}</label>
              <select className="select" data-testid="my-channel-preset" defaultValue=""
                onChange={(e) => {
                  const p = PRESETS.find((x) => x.id === e.target.value);
                  if (p && p.id) set({ provider: p.provider, base_url: p.base_url, model: p.model });
                }}>
                {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            </div>
            <div className="settings-field">
              <label className="settings-field__label">{t('form.ref')}</label>
              <input className="input mono" data-testid="my-channel-ref" value={draft.ref}
                disabled={editing} onChange={(e) => set({ ref: e.target.value })} />
            </div>
          </div>
          <div className="settings-row">
            <div className="settings-field">
              <label className="settings-field__label">{t('form.provider')}</label>
              <select className="select" data-testid="my-channel-provider" value={draft.provider}
                onChange={(e) => set({ provider: e.target.value as 'openai' | 'anthropic' })}>
                {PROVIDERS.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </div>
            <div className="settings-field">
              <label className="settings-field__label">{t('form.model')}</label>
              <input className="input mono" data-testid="my-channel-model" value={draft.model}
                onChange={(e) => set({ model: e.target.value })} />
            </div>
          </div>
          <div className="settings-field">
            <label className="settings-field__label">{t('form.baseUrl')}</label>
            <input className="input mono" data-testid="my-channel-base" value={draft.base_url}
              onChange={(e) => set({ base_url: e.target.value })} />
          </div>
          <div className="settings-row">
            <div className="settings-field">
              <label className="settings-field__label">{t('form.apiKeyEnv')}</label>
              <input className="input mono" value={draft.api_key_env}
                onChange={(e) => set({ api_key_env: e.target.value })} />
            </div>
            <div className="settings-field">
              <label className="settings-field__label">{t('form.apiKeyInline')}</label>
              <input className="input mono" type="password" autoComplete="off" data-testid="my-channel-key"
                placeholder={t('form.apiKeyInlineHint')} value={draft.api_key_inline}
                onChange={(e) => set({ api_key_inline: e.target.value })} />
            </div>
          </div>
          <div className="settings-row">
            <div className="settings-field">
              <label className="settings-field__label">{t('form.defaultThinking')}</label>
              <select className="select" value={draft.default_thinking} onChange={(e) => set({ default_thinking: e.target.value })}>
                {['off', 'low', 'high', 'max'].map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
            </div>
            <div className="settings-field">
              <label className="settings-field__label">{t('form.timeout')}</label>
              <input className="input mono" value={draft.timeout_seconds} onChange={(e) => set({ timeout_seconds: e.target.value })} />
            </div>
          </div>
          {saveError ? <div className="settings-inline-error" role="alert">{saveError}</div> : null}
          <div className="channel-form__actions">
            <button type="button" className="btn" onClick={() => setDraft(null)}>{t('form.cancel')}</button>
            <button type="submit" className="btn btn--primary" data-testid="my-channel-save" disabled={saving}>
              {saving ? t('nodes.saving') : t('form.save')}
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
