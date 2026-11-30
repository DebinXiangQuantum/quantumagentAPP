/**
 * QpuPanel.tsx —— 「真机运行」模块（logicalcloud QPU）。
 *
 * 职责：把当前分子轨迹**导出的 UCCSD 门电路**提交到真实量子处理器，展示
 * cloud-observed 的 job_id / 比特串计数 / 实测能量与历史记录。
 *
 * Props 契约：
 *  - `runId`：要提交的分子轨迹 id（切换分子时重新拉取计划与历史）；
 *  - `hasCircuit`：该轨迹是否导出了门电路；false 时禁用提交并给出原因。
 *
 * 交互行为：
 *  - 进入即并行拉取「在线后端列表」「测量分组计划」「本轨迹的历史记录」；
 *  - 提交前必须选后端 + 填 shots + 选测量组数（组数越多越贵，按组计费）；
 *  - 提交中显示排队提示（真机单组通常数秒到数十秒）；
 *  - 402 余额不足：原样展示后端消息（含报价与余额），不吞错误；
 *  - 历史记录可单条删除（只删本地记录，不影响云端 job）。
 *
 * 数据口径：counts/job_id 为真机实测（cloud-observed）；能量是已提交测量组上
 * 的实测线性组合，`coefficient_coverage < 1` 时只是部分和——UI 必须显示覆盖率。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getApi } from '../../api';
import { ApiError } from '../../api/client';
import { useTranslate } from '../../i18n';
import { interpretViaAgent } from './askAgent';
import type {
  ChemflowQpuBackendList,
  ChemflowQpuJob,
  ChemflowQpuPlan,
} from '../../types/domain';

/** 能量格式化：真机能量与 VQE/FCI 对比用 6 位小数（Hartree）。 */
function fmtEnergy(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(6) : '—';
}

function fmtPct(value: number | null | undefined, digits = 1): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? `${(value * 100).toFixed(digits)}%`
    : '—';
}

/** 把一次真机运行的关键数值整理成给 Agent 的解读上下文（中文提示词）。 */
function jobContextLines(job: ChemflowQpuJob): string[] {
  const lines: string[] = [
    `后端 ${job.backend}，job_id ${job.job_id}`,
    `shots ${job.shots} × ${job.groups_requested}/${job.groups_total} 测量组`,
    `上真机线路来源 ${job.circuit_source ?? '—'}；两比特门 ${job.n_two_qubit_gates ?? '—'}（拟设本体 ${job.gates_ansatz ?? '—'} 门）`,
    `实测能量 ${job.energy_hartree ?? '—'} Ha (± ${job.energy_stderr_hartree ?? '—'})；VQE ${job.vqe_energy_hartree ?? '—'} Ha；FCI ${job.fci_energy_hartree ?? '—'} Ha`,
    `哈密顿量系数覆盖率 ${job.coefficient_coverage ?? '—'}；HF 态占比 ${job.hf_probability ?? '—'}`,
    `耗时 ${job.duration_s} s`,
  ];
  const c = job.jobs?.[0]?.compile;
  if (c) {
    lines.push(
      `路由编译：${c.two_qubit_gates} 两比特门、SWAP ${c.swaps}、depth ${c.transpiled_depth}、估计保真度 ${c.estimated_fidelity}`,
    );
  }
  if (job.circuit_source_note) lines.push(`线路说明：${job.circuit_source_note}`);
  if (job.note) lines.push(`备注：${job.note}`);
  return lines;
}

/** counts → 归一化条形图（前 8 个态）。 */
function CountsBars({ job }: { job: ChemflowQpuJob }): JSX.Element | null {
  const rows = useMemo(() => {
    const counts = job.counts ?? {};
    const entries = Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
    const total = Object.values(counts).reduce((s, v) => s + v, 0) || 1;
    return entries.map(([bits, n]) => ({ bits, n, p: n / total }));
  }, [job.counts]);
  if (rows.length === 0) return null;
  return (
    <ul className="qpu-counts" data-testid="qpu-counts">
      {rows.map((r) => (
        <li key={r.bits} className="qpu-counts__row">
          <span className="qpu-counts__bits mono">{r.bits}</span>
          <span className="qpu-counts__bar">
            <span className="qpu-counts__fill" style={{ width: `${Math.max(2, r.p * 100)}%` }} />
          </span>
          <span className="qpu-counts__num mono">
            {r.n} · {fmtPct(r.p)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** 一次真机运行的结果卡片。 */
function QpuResult({ job }: { job: ChemflowQpuJob }): JSX.Element {
  const t = useTranslate();
  const delta =
    typeof job.energy_hartree === 'number' && typeof job.vqe_energy_hartree === 'number'
      ? job.energy_hartree - job.vqe_energy_hartree
      : null;
  return (
    <div className="qpu-result" data-testid="qpu-result">
      <dl className="trajectory-detail__grid">
        <div><dt>{t('qpu.backend')}</dt><dd className="mono">{job.backend}</dd></div>
        <div><dt>{t('qpu.jobId')}</dt><dd className="mono">{job.job_id}</dd></div>
        <div>
          <dt>{t('qpu.circuitSource')}</dt>
          <dd className="mono" data-testid="qpu-circuit-source">
            {job.circuit_source ?? '—'} · {job.n_two_qubit_gates ?? '—'} 2Q / {job.n_gates} 门
          </dd>
        </div>
        <div><dt>{t('qpu.energy')}</dt><dd className="mono">{fmtEnergy(job.energy_hartree)}</dd></div>
        <div>
          <dt>{t('qpu.stderr')}</dt>
          <dd className="mono">± {fmtEnergy(job.energy_stderr_hartree)}</dd>
        </div>
        <div><dt>{t('qpu.vqeEnergy')}</dt><dd className="mono">{fmtEnergy(job.vqe_energy_hartree)}</dd></div>
        <div>
          <dt>{t('qpu.delta')}</dt>
          <dd className="mono">{delta == null ? '—' : `${delta >= 0 ? '+' : ''}${delta.toFixed(6)}`}</dd>
        </div>
        <div>
          <dt>{t('qpu.coverage')}</dt>
          <dd className="mono" data-testid="qpu-coverage">
            {fmtPct(job.coefficient_coverage)}（{job.groups_requested}/{job.groups_total} {t('qpu.groupsUnit')}）
          </dd>
        </div>
        <div><dt>{t('qpu.hfProb')}</dt><dd className="mono">{fmtPct(job.hf_probability, 2)}</dd></div>
        <div><dt>{t('qpu.shots')}</dt><dd className="mono">{job.shots} × {job.groups_requested}</dd></div>
        <div><dt>{t('qpu.duration')}</dt><dd className="mono">{job.duration_s.toFixed(1)}s</dd></div>
      </dl>
      <p className="trajectory-detail__reason" data-testid="qpu-note">{job.note}</p>
      {job.reused ? (
        <p className="trajectory-detail__reason" data-testid="qpu-reused">
          {t('qpu.reused', { from: job.reused_from ?? job.job_id })}
        </p>
      ) : null}
      {job.jobs && job.jobs[0]?.compile ? (
        <p className="trajectory-detail__reason" data-testid="qpu-compile">
          {t('qpu.compile')}: <span className="mono">
            {job.jobs[0].compile.physical_qubits.join(',')} · {job.jobs[0].compile.swaps} SWAP ·{' '}
            {job.jobs[0].compile.two_qubit_gates} 2Q · depth {job.jobs[0].compile.transpiled_depth} ·{' '}
            {t('qpu.estFidelity')} {(job.jobs[0].compile.estimated_fidelity * 100).toFixed(1)}%
          </span>
        </p>
      ) : null}
      <CountsBars job={job} />
      {job.jobs && job.jobs.length > 0 ? (
        <div className="energy-table-wrap">
          <table className="energy-table" data-testid="qpu-groups">
            <thead>
              <tr>
                <th>#</th>
                <th>{t('qpu.jobId')}</th>
                <th>{t('qpu.paulis')}</th>
                <th>{t('qpu.energy')}</th>
                <th>shots</th>
              </tr>
            </thead>
            <tbody>
              {job.jobs.map((g) => (
                <tr key={g.group}>
                  <td className="mono">{g.group}</td>
                  <td className="mono">{g.job_id ?? '—'}</td>
                  <td className="mono qpu-paulis">{(g.paulis ?? []).join('')}</td>
                  <td className="mono">{fmtEnergy(g.energy_hartree)}</td>
                  <td className="mono">{g.shots}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

export function QpuPanel({
  runId,
  hasCircuit,
  gates,
}: {
  runId: string;
  hasCircuit: boolean;
  /** 该运行导出的门数：门数越多真机退相干越严重（用于显式提醒）。 */
  gates?: number | null;
}): JSX.Element {
  const t = useTranslate();
  const [backends, setBackends] = useState<ChemflowQpuBackendList | null>(null);
  const [plan, setPlan] = useState<ChemflowQpuPlan | null>(null);
  const [history, setHistory] = useState<ChemflowQpuJob[]>([]);
  const [backend, setBackend] = useState<string>('');
  const [shots, setShots] = useState<number>(1024);
  const [groups, setGroups] = useState<number>(1);
  const [circuitSource, setCircuitSource] = useState<string>('lean');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState<ChemflowQpuJob | null>(null);
  const [interpBusy, setInterpBusy] = useState(false);

  const loadJobs = useCallback(async () => {
    try {
      const all = await getApi().listChemflowQpuJobs();
      setHistory(all.filter((j) => !j.run_id || j.run_id === runId));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [runId]);

  useEffect(() => {
    let cancelled = false;
    setCurrent(null);
    setError(null);
    getApi()
      .listChemflowQpuBackends()
      .then((list) => {
        if (cancelled) return;
        setBackends(list);
        const first = list.backends.find((b) => b.online);
        if (first) setBackend((prev) => prev || first.name);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    getApi()
      .getChemflowQpuPlan(runId)
      .then((p) => {
        if (!cancelled) setPlan(p);
      })
      .catch(() => {
        // 计划需要重跑一次 PySCF 建哈密顿量，失败时不阻塞页面（提交时会再报具体原因）
        if (!cancelled) setPlan(null);
      });
    void loadJobs();
    return () => {
      cancelled = true;
    };
  }, [runId, loadJobs]);

  const onlineBackends = (backends?.backends ?? []).filter((b) => b.online);
  const maxGroups = plan?.n_groups ?? 200;

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const job = await getApi().submitChemflowQpuJob({
        run_id: runId,
        shots: Math.max(1, Math.floor(shots)),
        backend: backend || null,
        groups: Math.max(1, Math.min(maxGroups, Math.floor(groups))),
        circuit_source: circuitSource,
      });
      setCurrent(job);
      await loadJobs();
    } catch (err) {
      // 402 余额不足：消息里已含报价/余额，原样展示；其余错误同样透传。
      const message =
        err instanceof ApiError
          ? `${err.status} · ${err.message}`
          : err instanceof Error
            ? err.message
            : String(err);
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  /** 一键让平台 Agent 解读这次真机结果：新建会话 → 发送上下文 → 回到对话页看流式回答。 */
  const askInterpret = async (job: ChemflowQpuJob): Promise<void> => {
    if (interpBusy) return;
    setInterpBusy(true);
    setError(null);
    try {
      const subject = `${job.formula ?? job.molecule ?? job.run_id ?? '分子'} 真机运行结果`;
      await interpretViaAgent(subject, jobContextLines(job));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInterpBusy(false);
    }
  };

  const removeJob = async (jobId: string): Promise<void> => {
    try {
      await getApi().deleteChemflowQpuJob(jobId);
      if (current?.job_id === jobId) setCurrent(null);
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="trajectory-detail__block" data-testid="qpu-panel">
      <h3 className="trajectory-detail__block-title">
        {t('qpu.title')}
        <span className="circuit-kind-badge">{t('qpu.sourceBadge')}</span>
      </h3>

      <dl className="trajectory-detail__grid">
        <div>
          <dt>{t('qpu.online')}</dt>
          <dd className="mono" data-testid="qpu-online">
            {backends ? `${backends.online} / ${backends.backends.length}` : '—'}
          </dd>
        </div>
        <div>
          <dt>{t('qpu.plan')}</dt>
          <dd className="mono" data-testid="qpu-plan">
            {plan ? `${plan.n_terms} terms · ${plan.n_groups} ${t('qpu.groupsUnit')}` : '—'}
          </dd>
        </div>
        <div>
          <dt>{t('qpu.qubits')}</dt>
          <dd className="mono">{plan?.n_qubits ?? '—'}</dd>
        </div>
      </dl>

      {!backends?.ok && backends?.error ? (
        <p className="trajectory-detail__reason" data-testid="qpu-backend-error">
          {backends.error}
        </p>
      ) : null}

      <div className="qpu-form">
        <label>
          <span>{t('qpu.backend')}</span>
          <select
            value={backend}
            onChange={(e) => setBackend(e.target.value)}
            data-testid="qpu-backend-select"
            disabled={busy || onlineBackends.length === 0}
          >
            {onlineBackends.length === 0 ? <option value="">{t('qpu.noBackend')}</option> : null}
            {onlineBackends.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
                {b.qubits ? ` · ${b.qubits}Q` : ''}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>{t('qpu.shots')}</span>
          <input
            type="number"
            min={1}
            max={100000}
            step={1}
            value={shots}
            onChange={(e) => setShots(Number(e.target.value))}
            data-testid="qpu-shots"
            disabled={busy}
          />
        </label>
        <label>
          <span title={t('qpu.groupsHint')}>{t('qpu.groups')}</span>
          <input
            type="number"
            min={1}
            max={maxGroups}
            step={1}
            value={groups}
            onChange={(e) => setGroups(Number(e.target.value))}
            data-testid="qpu-groups"
            disabled={busy}
          />
        </label>
        <label>
          <span title={t('qpu.circuitSourceHint')}>{t('qpu.circuitSource')}</span>
          <select
            value={circuitSource}
            onChange={(e) => setCircuitSource(e.target.value)}
            data-testid="qpu-circuit-source-select"
            disabled={busy}
          >
            <option value="lean">{t('qpu.sourceLean')}</option>
            <option value="min">{t('qpu.sourceMin')}</option>
            <option value="ansatz">{t('qpu.sourceAnsatz')}</option>
          </select>
        </label>
        <button
          type="button"
          className="btn btn--sm"
          onClick={() => void submit()}
          disabled={busy || !hasCircuit || onlineBackends.length === 0}
          data-testid="qpu-submit"
        >
          {busy ? t('qpu.running') : t('qpu.submit')}
        </button>
      </div>
      <p className="trajectory-detail__reason">{t('qpu.groupsHint')}</p>
      <p className="trajectory-detail__reason" data-testid="qpu-circuit-source-hint">
        {t('qpu.circuitSourceHint')}
      </p>
      {typeof gates === 'number' && gates > 150 ? (
        <p className="trajectory-detail__reason" data-testid="qpu-deep-warn">
          {t('qpu.deepWarn', { gates })}
        </p>
      ) : null}
      {!hasCircuit ? (
        <p className="trajectory-detail__reason" data-testid="qpu-no-circuit">
          {t('qpu.noCircuit')}
        </p>
      ) : null}
      {busy ? (
        <p className="trajectory-detail__reason" data-testid="qpu-queued">
          {t('qpu.queued')}
        </p>
      ) : null}
      {error ? (
        <div className="trajectory-page__error" role="alert" data-testid="qpu-error">
          {error}
        </div>
      ) : null}

      {current ? (
        <>
          <QpuResult job={current} />
          <div className="qpu-interpret">
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => void askInterpret(current)}
              disabled={interpBusy}
              data-testid="qpu-ask-agent"
            >
              {interpBusy ? t('qpu.interpreting') : t('qpu.askAgent')}
            </button>
          </div>
        </>
      ) : null}

      <div className="qpu-history">
        <span className="vqe-curve__title">{t('qpu.history')}</span>
        {history.length === 0 ? (
          <p className="trajectory-detail__reason" data-testid="qpu-history-empty">
            {t('qpu.historyEmpty')}
          </p>
        ) : (
          <ul className="qpu-history__list" data-testid="qpu-history">
            {history.map((h) => (
              <li key={h.job_id} className="qpu-history__row">
                <button
                  type="button"
                  className="qpu-history__btn"
                  onClick={() => setCurrent(h)}
                  title={h.job_id}
                >
                  <span className="mono qpu-history__id" title={h.job_id}>
                    {h.backend} · {h.job_id.length > 14 ? `${h.job_id.slice(0, 14)}…` : h.job_id}
                  </span>
                  <span className="mono">{h.circuit_source ?? '—'}</span>
                  <span className="mono">{fmtEnergy(h.energy_hartree)} Ha</span>
                  <span className="mono">{fmtPct(h.coefficient_coverage)}</span>
                  <span className="mono">{h.shots} × {h.groups_requested}</span>
                  <span className="mono">{new Date(h.created).toLocaleString()}</span>
                </button>
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={() => void removeJob(h.job_id)}
                  data-testid={`qpu-delete-${h.job_id}`}
                >
                  {t('qpu.delete')}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
