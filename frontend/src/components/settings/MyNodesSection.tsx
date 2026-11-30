/**
 * MyNodesSection.tsx —— 普通用户的「我的服务器/计算节点」（v1.12）。
 *
 * 只管理**当前租户自己的** GPU/CPU 节点（`/me/hardware/nodes`），其它用户与
 * 官方管理员都看不到、也改不了；私有节点只对本人可调度。可填 host（服务器分组）
 * / ssh_key（secrets/ssh 文件名）/ exec_url（反向隧道）/ 规格。按 host 归组展示。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getApi } from '../../api';
import { useTranslate } from '../../i18n';
import type { MyNode, MyNodeInput, NodeStatus } from '../../types/domain';

interface Draft {
  ref: string; kind: 'gpu' | 'cpu'; name: string; model: string; capacity: string;
  host: string; status: NodeStatus; ssh_key: string; exec_url: string;
  vram_total_gb: string; cpu_cores: string; memory_total_gb: string;
}
const EMPTY: Draft = {
  ref: '', kind: 'gpu', name: '', model: '', capacity: '1', host: '', status: 'online',
  ssh_key: '', exec_url: '', vram_total_gb: '', cpu_cores: '', memory_total_gb: '',
};
function draftOf(n: MyNode): Draft {
  return {
    ref: n.ref, kind: n.kind, name: n.name, model: n.model, capacity: String(n.capacity),
    host: n.host ?? '', status: n.status, ssh_key: n.ssh_key ?? '', exec_url: n.exec_url ?? '',
    vram_total_gb: '', cpu_cores: '', memory_total_gb: '',
  };
}
export function validateMyNodeDraft(d: Draft): Record<string, string> {
  const e: Record<string, string> = {};
  if (!/^[A-Za-z0-9_-]+$/.test(d.ref.trim())) e.ref = 'nodes.error.id';
  if (d.name.trim().length === 0) e.name = 'nodes.error.required';
  if (d.model.trim().length === 0) e.model = 'nodes.error.required';
  const cap = Number(d.capacity);
  if (!Number.isInteger(cap) || cap <= 0) e.capacity = 'nodes.error.capacity';
  return e;
}
function groupByHost(nodes: MyNode[]): Array<{ host: string; items: MyNode[] }> {
  const order: string[] = []; const map = new Map<string, MyNode[]>();
  for (const n of nodes) {
    const h = (n.host ?? '').trim() || '—';
    if (!map.has(h)) { map.set(h, []); order.push(h); }
    map.get(h)!.push(n);
  }
  return order.map((host) => ({ host, items: map.get(host)! }));
}

export function MyNodesSection(): JSX.Element {
  const t = useTranslate();
  const [nodes, setNodes] = useState<MyNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [edit, setEdit] = useState(false);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [armed, setArmed] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { const r = await getApi().listMyHardwareNodes(); setNodes(Array.isArray(r.nodes) ? r.nodes : []); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const groups = useMemo(() => groupByHost(nodes), [nodes]);
  const set = (patch: Partial<Draft>): void => setDraft((d) => (d ? { ...d, ...patch } : d));

  const save = async (): Promise<void> => {
    if (!draft) return;
    const v = validateMyNodeDraft(draft); setErrs(v);
    if (Object.keys(v).length) return;
    const input: MyNodeInput = {
      kind: draft.kind, name: draft.name.trim(), model: draft.model.trim(), capacity: Number(draft.capacity),
      status: draft.status, host: draft.host.trim() || null, ssh_key: draft.ssh_key.trim() || null,
      exec_url: draft.exec_url.trim() || null,
    };
    if (draft.kind === 'gpu' && draft.vram_total_gb.trim()) input.vram_total_gb = Number(draft.vram_total_gb);
    if (draft.kind === 'cpu') {
      if (draft.cpu_cores.trim()) input.cpu_cores = Number(draft.cpu_cores);
      if (draft.memory_total_gb.trim()) input.memory_total_gb = Number(draft.memory_total_gb);
    }
    setSaving(true); setSaveError(null);
    try { await getApi().putMyHardwareNode(draft.ref.trim(), input); setDraft(null); await load(); }
    catch (e) { setSaveError(e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  };
  const remove = async (n: MyNode): Promise<void> => {
    if (armed !== n.ref) { setArmed(n.ref); return; }
    setArmed(null);
    try { await getApi().deleteMyHardwareNode(n.ref); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  return (
    <section className="settings-section" data-testid="my-nodes-section">
      <header className="settings-section__header">
        <h3 className="settings-section__title settings-section__title--row">
          {t('myNodes.title')}
          <button type="button" className="btn btn--sm" data-testid="my-node-new"
            onClick={() => { setDraft({ ...EMPTY }); setEdit(false); setErrs({}); setSaveError(null); }}>
            + {t('nodes.new')}
          </button>
        </h3>
      </header>

      {loading ? <p className="settings-hint">{t('myNodes.loading')}</p> : null}
      {error ? <div className="settings-inline-error" role="alert">{error}</div> : null}
      {!loading && !error && nodes.length === 0 ? <p className="settings-hint">{t('myNodes.empty')}</p> : null}

      {groups.map((g) => (
        <div key={g.host} className="nodes-host" data-testid={`my-node-host-${g.host}`}>
          <h4 className="nodes-host__title">🖥 {t('nodes.hostGroup', { host: g.host, count: g.items.length })}</h4>
          <table className="settings-table nodes-table">
            <thead><tr>
              <th>{t('nodes.col.name')}</th><th>{t('nodes.col.kind')}</th><th>{t('nodes.col.model')}</th>
              <th>{t('nodes.col.status')}</th><th>{t('nodes.col.ssh')}</th><th>{t('nodes.col.exec')}</th><th>{t('nodes.col.actions')}</th>
            </tr></thead>
            <tbody>
              {g.items.map((n) => (
                <tr key={n.ref} data-testid={`my-node-row-${n.ref}`}>
                  <td className="mono">{n.name}<div className="nodes-id mono">{n.ref}</div></td>
                  <td><span className={`node-kind node-kind--${n.kind}`}>{t(`nodes.kind.${n.kind}`)}</span></td>
                  <td className="mono">{n.model}</td>
                  <td><span className={`node-status node-status--${n.status}`}>{t(`nodes.status.${n.status}`)}</span></td>
                  <td className="mono">{n.has_ssh_key ? `√ ${n.ssh_key}` : t('nodes.ssh.none')}</td>
                  <td className="mono truncate">{n.exec_url ?? '—'}</td>
                  <td className="nodes-actions">
                    <button type="button" className="btn btn--sm" data-testid={`my-node-edit-${n.ref}`}
                      onClick={() => { setDraft(draftOf(n)); setEdit(true); setErrs({}); setSaveError(null); }}>
                      {t('nodes.action.edit')}
                    </button>
                    <button type="button" className={`btn btn--sm${armed === n.ref ? ' btn--danger' : ''}`}
                      data-testid={`my-node-delete-${n.ref}`} onClick={() => void remove(n)}>
                      {armed === n.ref ? t('nodes.action.confirmDelete') : t('nodes.action.delete')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}

      {draft ? (
        <form className="settings-form nodes-form" data-testid="my-node-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <h4 className="settings-form__title">{edit ? t('nodes.form.edit', { id: draft.ref }) : t('nodes.form.new')}</h4>
          <div className="settings-form__grid">
            <label className="settings-field"><span className="settings-field__label">{t('nodes.field.id')}</span>
              <input className="input mono" data-testid="my-node-ref" value={draft.ref} disabled={edit} onChange={(e) => set({ ref: e.target.value })} />
              {errs.ref ? <span className="settings-error-text">{t(errs.ref)}</span> : null}</label>
            <label className="settings-field"><span className="settings-field__label">{t('nodes.col.kind')}</span>
              <select className="input" data-testid="my-node-kind" value={draft.kind} onChange={(e) => set({ kind: e.target.value as 'gpu' | 'cpu' })}>
                <option value="gpu">{t('nodes.kind.gpu')}</option><option value="cpu">{t('nodes.kind.cpu')}</option>
              </select></label>
            <label className="settings-field"><span className="settings-field__label">{t('nodes.field.name')}</span>
              <input className="input" data-testid="my-node-name" value={draft.name} onChange={(e) => set({ name: e.target.value })} />
              {errs.name ? <span className="settings-error-text">{t(errs.name)}</span> : null}</label>
            <label className="settings-field"><span className="settings-field__label">{t('nodes.field.model')}</span>
              <input className="input mono" data-testid="my-node-model" value={draft.model} onChange={(e) => set({ model: e.target.value })} />
              {errs.model ? <span className="settings-error-text">{t(errs.model)}</span> : null}</label>
            <label className="settings-field"><span className="settings-field__label">{t('nodes.field.host')}</span>
              <input className="input" data-testid="my-node-host" value={draft.host} placeholder="A100" onChange={(e) => set({ host: e.target.value })} />
              <span className="settings-hint">{t('nodes.field.hostHint')}</span></label>
            <label className="settings-field"><span className="settings-field__label">{t('nodes.field.capacity')}</span>
              <input className="input mono" data-testid="my-node-capacity" value={draft.capacity} onChange={(e) => set({ capacity: e.target.value })} />
              {errs.capacity ? <span className="settings-error-text">{t(errs.capacity)}</span> : null}</label>
            <label className="settings-field"><span className="settings-field__label">{t('nodes.field.status')}</span>
              <select className="input" data-testid="my-node-status" value={draft.status} onChange={(e) => set({ status: e.target.value as NodeStatus })}>
                <option value="online">{t('nodes.status.online')}</option><option value="offline">{t('nodes.status.offline')}</option>
              </select></label>
            <label className="settings-field"><span className="settings-field__label">{t('nodes.field.sshKey')}</span>
              <input className="input mono" data-testid="my-node-ssh" value={draft.ssh_key} placeholder="my_ed25519" onChange={(e) => set({ ssh_key: e.target.value })} />
              <span className="settings-hint">{t('nodes.field.sshKeyHint')}</span></label>
            <label className="settings-field settings-field--wide"><span className="settings-field__label">{t('nodes.field.execUrl')}</span>
              <input className="input mono" data-testid="my-node-exec" value={draft.exec_url} placeholder="http://127.0.0.1:9100" onChange={(e) => set({ exec_url: e.target.value })} />
              <span className="settings-hint">{t('nodes.field.execUrlHint')}</span></label>
            {draft.kind === 'gpu' ? (
              <label className="settings-field"><span className="settings-field__label">{t('nodes.field.vram')}</span>
                <input className="input mono" data-testid="my-node-vram" value={draft.vram_total_gb} onChange={(e) => set({ vram_total_gb: e.target.value })} /></label>
            ) : (<>
              <label className="settings-field"><span className="settings-field__label">{t('nodes.field.cpuCores')}</span>
                <input className="input mono" data-testid="my-node-cpu-cores" value={draft.cpu_cores} onChange={(e) => set({ cpu_cores: e.target.value })} /></label>
              <label className="settings-field"><span className="settings-field__label">{t('nodes.field.memory')}</span>
                <input className="input mono" data-testid="my-node-memory" value={draft.memory_total_gb} onChange={(e) => set({ memory_total_gb: e.target.value })} /></label>
            </>)}
          </div>
          {saveError ? <p className="settings-error-text" data-testid="my-node-save-error">{saveError}</p> : null}
          <div className="settings-form__actions">
            <button type="submit" className="btn btn--primary btn--sm" data-testid="my-node-save" disabled={saving}>
              {saving ? t('nodes.saving') : t('nodes.save')}</button>
            <button type="button" className="btn btn--sm" data-testid="my-node-cancel" onClick={() => setDraft(null)}>{t('nodes.action.cancel')}</button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
