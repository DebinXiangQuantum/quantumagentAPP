/**
 * NodesSection.tsx —— 设置页分区「服务器与计算节点」（v1.10，admin API）。
 *
 * 职责：
 *  - 按服务器（host）分组列出 GPU/CPU 计算节点（GET /admin/hardware/nodes）：
 *    同一台机器（如 A100）的 GPU 与多个 CPU 节点归到一个服务器之下；
 *  - 新增/编辑节点：host / ssh_key（secrets/ssh 文件名，绝不回传私钥本体）/
 *    exec_url / 规格（GPU 显存或 CPU 核数+内存）；保存 PUT 即时生效；
 *  - 删除：两段式内联确认；基底节点由后端 409 拒绝（错误内联展示）。
 * Props 契约：无 props（经 getApi() 调用 admin 端点）。
 * 失败行为：加载/保存/删除失败内联错误条 + 重试；不崩溃。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getApi } from '../../api';
import { useTranslate } from '../../i18n';
import type { HardwareNodeAdmin, HardwareNodeAdminInput, NodeStatus } from '../../types/domain';

interface NodeDraft {
  id: string;
  kind: 'gpu' | 'cpu';
  name: string;
  model: string;
  capacity: string;
  host: string;
  status: NodeStatus;
  ssh_key: string;
  exec_url: string;
  vram_total_gb: string;
  cpu_cores: string;
  memory_total_gb: string;
}

const EMPTY_DRAFT: NodeDraft = {
  id: '', kind: 'gpu', name: '', model: '', capacity: '1', host: '', status: 'online',
  ssh_key: '', exec_url: '', vram_total_gb: '', cpu_cores: '', memory_total_gb: '',
};

function draftOf(node: HardwareNodeAdmin): NodeDraft {
  return {
    id: node.id, kind: node.kind === 'cpu' ? 'cpu' : 'gpu', name: node.name, model: node.model,
    capacity: String(node.capacity), host: node.host ?? '', status: node.status,
    ssh_key: node.ssh_key ?? '', exec_url: node.exec_url ?? '',
    vram_total_gb: '', cpu_cores: '', memory_total_gb: '',
  };
}

/** 表单校验：返回字段级错误 key（空对象 = 通过）。 */
export function validateNodeDraft(d: NodeDraft): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!/^[A-Za-z0-9_-]+$/.test(d.id.trim())) errors.id = 'nodes.error.id';
  if (d.name.trim().length === 0) errors.name = 'nodes.error.required';
  if (d.model.trim().length === 0) errors.model = 'nodes.error.required';
  const cap = Number(d.capacity);
  if (!Number.isInteger(cap) || cap <= 0) errors.capacity = 'nodes.error.capacity';
  return errors;
}

function groupByHost(nodes: HardwareNodeAdmin[]): Array<{ host: string; items: HardwareNodeAdmin[] }> {
  const order: string[] = [];
  const map = new Map<string, HardwareNodeAdmin[]>();
  for (const node of nodes) {
    const host = (node.host ?? '').trim() || '—';
    if (!map.has(host)) { map.set(host, []); order.push(host); }
    map.get(host)!.push(node);
  }
  return order.map((host) => ({ host, items: map.get(host)! }));
}

export function NodesSection(props: { adminBadge?: boolean }): JSX.Element {
  const t = useTranslate();
  const [nodes, setNodes] = useState<HardwareNodeAdmin[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<NodeDraft | null>(null);
  const [isNew, setIsNew] = useState(true);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [armedDelete, setArmedDelete] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getApi().listAdminHardwareNodes();
      setNodes(Array.isArray(res.nodes) ? res.nodes : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const groups = useMemo(() => groupByHost(nodes), [nodes]);

  const openNew = (): void => {
    setDraft({ ...EMPTY_DRAFT });
    setIsNew(true);
    setFormErrors({});
    setSaveError(null);
  };
  const openEdit = (node: HardwareNodeAdmin): void => {
    setDraft(draftOf(node));
    setIsNew(false);
    setFormErrors({});
    setSaveError(null);
  };

  const save = async (): Promise<void> => {
    if (!draft) return;
    const errs = validateNodeDraft(draft);
    setFormErrors(errs);
    if (Object.keys(errs).length > 0) return;
    const input: HardwareNodeAdminInput = {
      kind: draft.kind,
      name: draft.name.trim(),
      model: draft.model.trim(),
      capacity: Number(draft.capacity),
      status: draft.status,
      host: draft.host.trim() || null,
      ssh_key: draft.ssh_key.trim() || null,
      exec_url: draft.exec_url.trim() || null,
    };
    if (draft.kind === 'gpu' && draft.vram_total_gb.trim()) {
      input.vram_total_gb = Number(draft.vram_total_gb);
    }
    if (draft.kind === 'cpu') {
      if (draft.cpu_cores.trim()) input.cpu_cores = Number(draft.cpu_cores);
      if (draft.memory_total_gb.trim()) input.memory_total_gb = Number(draft.memory_total_gb);
    }
    setSaving(true);
    setSaveError(null);
    try {
      await getApi().putAdminHardwareNode(draft.id.trim(), input);
      setDraft(null);
      await load();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (node: HardwareNodeAdmin): Promise<void> => {
    if (armedDelete !== node.id) { setArmedDelete(node.id); return; }
    setArmedDelete(null);
    try {
      await getApi().deleteAdminHardwareNode(node.id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const set = (patch: Partial<NodeDraft>): void => setDraft((d) => (d ? { ...d, ...patch } : d));

  return (
    <section className="settings-section" data-testid="nodes-section">
      <header className="settings-section__header">
        <h3 className="settings-section__title">{t('settings.nodes.title')}</h3>
        {props.adminBadge ? <span className="settings-badge">{t('settings.nodes.badge')}</span> : null}
        <button type="button" className="btn btn--sm" data-testid="node-new" onClick={openNew}>
          + {t('nodes.new')}
        </button>
      </header>

      {loading ? <p className="settings-hint" data-testid="nodes-loading">{t('nodes.loading')}</p> : null}
      {error ? (
        <div className="settings-error" data-testid="nodes-error">
          <span>{error}</span>
          <button type="button" className="btn btn--sm" onClick={() => void load()}>{t('nodes.retry')}</button>
        </div>
      ) : null}

      {!loading && !error && nodes.length === 0 ? (
        <p className="settings-hint">{t('nodes.empty')}</p>
      ) : null}

      {!loading && !error
        ? groups.map((group) => (
            <div key={group.host} className="nodes-host" data-testid={`node-host-${group.host}`}>
              <h4 className="nodes-host__title">
                🖥 {t('nodes.hostGroup', { host: group.host, count: group.items.length })}
              </h4>
              <table className="settings-table nodes-table">
                <thead>
                  <tr>
                    <th>{t('nodes.col.name')}</th>
                    <th>{t('nodes.col.kind')}</th>
                    <th>{t('nodes.col.model')}</th>
                    <th>{t('nodes.col.status')}</th>
                    <th>{t('nodes.col.ssh')}</th>
                    <th>{t('nodes.col.exec')}</th>
                    <th>{t('nodes.col.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {group.items.map((node) => (
                    <tr key={node.id} data-testid={`node-row-${node.id}`}>
                      <td className="mono">{node.name}<div className="nodes-id mono">{node.id}</div></td>
                      <td><span className={`node-kind node-kind--${node.kind}`}>{t(`nodes.kind.${node.kind}`)}</span></td>
                      <td className="mono">{node.model}</td>
                      <td>
                        <span className={`node-status node-status--${node.status}`}>
                          {t(`nodes.status.${node.status}`)}
                        </span>
                      </td>
                      <td className="mono">{node.has_ssh_key ? `√ ${node.ssh_key}` : t('nodes.ssh.none')}</td>
                      <td className="mono truncate">{node.exec_url ?? '—'}</td>
                      <td className="nodes-actions">
                        <button type="button" className="btn btn--sm" data-testid={`node-edit-${node.id}`} onClick={() => openEdit(node)}>
                          {t('nodes.action.edit')}
                        </button>
                        <button
                          type="button"
                          className={`btn btn--sm${armedDelete === node.id ? ' btn--danger' : ''}`}
                          data-testid={`node-delete-${node.id}`}
                          onClick={() => void remove(node)}
                        >
                          {armedDelete === node.id ? t('nodes.action.confirmDelete') : t('nodes.action.delete')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))
        : null}

      {draft ? (
        <form
          className="settings-form nodes-form"
          data-testid="node-form"
          onSubmit={(e) => { e.preventDefault(); void save(); }}
        >
          <h4 className="settings-form__title">
            {isNew ? t('nodes.form.new') : t('nodes.form.edit', { id: draft.id })}
          </h4>
          <div className="settings-form__grid">
            <label className="settings-field">
              <span className="settings-field__label">{t('nodes.field.id')}</span>
              <input className="input mono" data-testid="node-form-id" value={draft.id}
                disabled={!isNew} onChange={(e) => set({ id: e.target.value })} />
              {formErrors.id ? <span className="settings-error-text">{t(formErrors.id)}</span> : null}
            </label>
            <label className="settings-field">
              <span className="settings-field__label">{t('nodes.col.kind')}</span>
              <select className="input" data-testid="node-form-kind" value={draft.kind}
                onChange={(e) => set({ kind: e.target.value as 'gpu' | 'cpu' })}>
                <option value="gpu">{t('nodes.kind.gpu')}</option>
                <option value="cpu">{t('nodes.kind.cpu')}</option>
              </select>
            </label>
            <label className="settings-field">
              <span className="settings-field__label">{t('nodes.field.name')}</span>
              <input className="input" data-testid="node-form-name" value={draft.name}
                onChange={(e) => set({ name: e.target.value })} />
              {formErrors.name ? <span className="settings-error-text">{t(formErrors.name)}</span> : null}
            </label>
            <label className="settings-field">
              <span className="settings-field__label">{t('nodes.field.model')}</span>
              <input className="input mono" data-testid="node-form-model" value={draft.model}
                onChange={(e) => set({ model: e.target.value })} />
              {formErrors.model ? <span className="settings-error-text">{t(formErrors.model)}</span> : null}
            </label>
            <label className="settings-field">
              <span className="settings-field__label">{t('nodes.field.host')}</span>
              <input className="input" data-testid="node-form-host" value={draft.host}
                placeholder="A100" onChange={(e) => set({ host: e.target.value })} />
              <span className="settings-hint">{t('nodes.field.hostHint')}</span>
            </label>
            <label className="settings-field">
              <span className="settings-field__label">{t('nodes.field.capacity')}</span>
              <input className="input mono" data-testid="node-form-capacity" value={draft.capacity}
                onChange={(e) => set({ capacity: e.target.value })} />
              {formErrors.capacity ? <span className="settings-error-text">{t(formErrors.capacity)}</span> : null}
            </label>
            <label className="settings-field">
              <span className="settings-field__label">{t('nodes.field.status')}</span>
              <select className="input" data-testid="node-form-status" value={draft.status}
                onChange={(e) => set({ status: e.target.value as NodeStatus })}>
                <option value="online">{t('nodes.status.online')}</option>
                <option value="offline">{t('nodes.status.offline')}</option>
              </select>
            </label>
            <label className="settings-field">
              <span className="settings-field__label">{t('nodes.field.sshKey')}</span>
              <input className="input mono" data-testid="node-form-ssh" value={draft.ssh_key}
                placeholder="a100_ed25519" onChange={(e) => set({ ssh_key: e.target.value })} />
              <span className="settings-hint">{t('nodes.field.sshKeyHint')}</span>
            </label>
            <label className="settings-field settings-field--wide">
              <span className="settings-field__label">{t('nodes.field.execUrl')}</span>
              <input className="input mono" data-testid="node-form-exec" value={draft.exec_url}
                placeholder="http://127.0.0.1:9011" onChange={(e) => set({ exec_url: e.target.value })} />
              <span className="settings-hint">{t('nodes.field.execUrlHint')}</span>
            </label>
            {draft.kind === 'gpu' ? (
              <label className="settings-field">
                <span className="settings-field__label">{t('nodes.field.vram')}</span>
                <input className="input mono" data-testid="node-form-vram" value={draft.vram_total_gb}
                  onChange={(e) => set({ vram_total_gb: e.target.value })} />
              </label>
            ) : (
              <>
                <label className="settings-field">
                  <span className="settings-field__label">{t('nodes.field.cpuCores')}</span>
                  <input className="input mono" data-testid="node-form-cpu-cores" value={draft.cpu_cores}
                    onChange={(e) => set({ cpu_cores: e.target.value })} />
                </label>
                <label className="settings-field">
                  <span className="settings-field__label">{t('nodes.field.memory')}</span>
                  <input className="input mono" data-testid="node-form-memory" value={draft.memory_total_gb}
                    onChange={(e) => set({ memory_total_gb: e.target.value })} />
                </label>
              </>
            )}
          </div>
          {saveError ? <p className="settings-error-text" data-testid="node-save-error">{saveError}</p> : null}
          <div className="settings-form__actions">
            <button type="submit" className="btn btn--primary btn--sm" data-testid="node-form-save" disabled={saving}>
              {saving ? t('nodes.saving') : t('nodes.save')}
            </button>
            <button type="button" className="btn btn--sm" data-testid="node-form-cancel" onClick={() => setDraft(null)}>
              {t('nodes.action.cancel')}
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
