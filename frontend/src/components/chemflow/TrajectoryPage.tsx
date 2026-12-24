/**
 * TrajectoryPage.tsx —— ChemFlow 分子流水线轨迹（按分子展示）。
 *
 * 背景（用户诉求）：把 Qchemflow 原生流水线的 5 个 skill 视为**一条链路**
 * （planner/modeling → design → candidates → critic → report → rules），
 * 每个分子整体跑一次；页面**不再区分 skill**，只按分子浏览。
 *
 * 交互（最新诉求）：
 *  - 概览：同一分子的不同参数（如不同活性空间 n_orb）**合并为一组**，可切换变体；
 *  - 详情：把长页面拆成**标签页**（流水线阶段 / 能量结果 / VQE 量子线路 /
 *    成本标度 / 决策报告），点击标签只看对应部分，避免一页过长。
 * Props 契约：无 props（数据来自 getApi()）。
 * 失败行为：加载失败 → 页内错误条 + 重试；空态 → 提示先跑一次。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getApi } from '../../api';
import { useUiStore } from '../../store/uiStore';
import { useTranslate } from '../../i18n';
import { moleculeFormula } from '../../utils/molecule';
import { MarkdownContent } from '../chat/MarkdownContent';
import { ReportDetail, dedupeReportGroups, type ReportGroup } from './ConversationReport';
import type { Artifact } from '../../types/domain';
import { EnergyCurveChart } from './EnergyCurveChart';
import { QpuPanel } from './QpuPanel';
import { interpretViaAgent } from './askAgent';
import {
  computeText,
  CostCurveBlock,
  VqeBlock,
} from './MoleculePanels';
import type {
  ChemflowMoleculeDetail,
  ChemflowMoleculeResult,
  ChemflowMoleculeSummary,
} from '../../types/domain';

type DetailTab = 'pipeline' | 'energy' | 'vqe' | 'cost' | 'qpu' | 'report';

interface MoleculeGroup {
  key: string;
  formula: string;
  charge: number;
  /** 同分子、仅参数不同的多次运行（按 n_orb 升序）。 */
  runs: ChemflowMoleculeSummary[];
}

function decisionClass(decision?: string | null): string {
  const value = (decision ?? '').toLowerCase();
  if (value.includes('refus')) return 'is-refuse';
  // accept / stop(use classical) / escalate 都是「已定论」的终态，用绿色徽标
  if (value.includes('accept') || value.includes('stop') || value.includes('escalate')) return 'is-accept';
  return 'is-revise';
}

function formatEnergy(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(6) : '—';
}

function formulaOf(summary: ChemflowMoleculeSummary): string {
  return summary.formula ?? moleculeFormula(summary.molecule, summary.charge ?? 0);
}

/** 一次运行的参数标签（活性空间，缺省退化为基组）。 */
function variantLabel(run: ChemflowMoleculeSummary): string {
  if (run.active && (run.active.n_elec != null || run.active.n_orb != null)) {
    return `${run.active.n_elec ?? '?'}e/${run.active.n_orb ?? '?'}o`;
  }
  return run.basis ?? '默认';
}

/** 把同一分子（相同化学式 + 电荷、参数不同）的运行合并成一组，内部按 n_orb 升序。 */
function groupRuns(runs: ChemflowMoleculeSummary[]): MoleculeGroup[] {
  const map = new Map<string, MoleculeGroup>();
  for (const r of runs) {
    const formula = formulaOf(r);
    const charge = r.charge ?? 0;
    const key = `${formula}|${charge}`;
    let g = map.get(key);
    if (!g) {
      g = { key, formula, charge, runs: [] };
      map.set(key, g);
    }
    g.runs.push(r);
  }
  for (const g of map.values()) {
    g.runs.sort(
      (a, b) => (a.active?.n_orb ?? 0) - (b.active?.n_orb ?? 0) || (a.run_id < b.run_id ? -1 : 1),
    );
  }
  return Array.from(map.values());
}

function spentText(spent?: Record<string, number> | null): string {
  if (!spent) return '—';
  const parts: string[] = [];
  if (typeof spent.wall_s === 'number') parts.push(`wall ${spent.wall_s.toFixed(2)}s`);
  if (typeof spent.cpu_core_s === 'number') parts.push(`cpu ${spent.cpu_core_s.toFixed(1)}s`);
  if (typeof spent.sim_shots === 'number') parts.push(`sim ${spent.sim_shots} shots`);
  return parts.length ? parts.join(' · ') : '—';
}

/** 整理一条分子轨迹的关键数值，作为「让 Agent 解读」的上下文。 */
function moleculeContextLines(
  detail: ChemflowMoleculeDetail | null,
  summary: ChemflowMoleculeSummary,
): string[] {
  const lines: string[] = [];
  const active = summary.active;
  lines.push(
    `分子 ${formulaOf(summary)}（run_id ${summary.run_id}），基组 ${summary.basis ?? '—'}，电荷 ${summary.charge ?? 0}` +
      (active ? `，活性空间 ${active.n_elec ?? '?'}e/${active.n_orb ?? '?'}o` : ''),
  );
  const v = detail?.vqe;
  if (v) {
    lines.push(
      `VQE 能量 ${formatEnergy(v.vqe_energy)} Ha（FCI 参考 ${formatEnergy(v.fci_energy)} Ha，` +
        `HF ${formatEnergy(v.hf_energy)} Ha，相关能恢复 ${typeof v.correlation_recovered === 'number' ? (v.correlation_recovered * 100).toFixed(1) + '%' : '—'}）`,
    );
    if (v.sampling?.ok) {
      lines.push(
        `有限 shots 采样实测 ${formatEnergy(v.sampling.measured_energy_hartree)} Ha ` +
          `(± ${typeof v.sampling.energy_stderr_hartree === 'number' ? v.sampling.energy_stderr_hartree.toExponential(1) : '—'})，` +
          `shots ${v.sampling.shots ?? '—'}，HF 态占比 ${typeof v.sampling.hf_state_probability === 'number' ? (v.sampling.hf_state_probability * 100).toFixed(1) + '%' : '—'}`,
      );
    }
    if (typeof v.n_gates === 'number') lines.push(`主线路 ${v.n_gates} 门（${v.circuit_kind ?? '—'}）`);
    if (v.circuit_min_note) lines.push(`最小等价线路：${v.circuit_min_note}`);
    if (v.circuit_lean_note) lines.push(`高压缩抗噪线路：${v.circuit_lean_note}`);
  }
  for (const r of detail?.results ?? summary.results ?? []) {
    if (typeof r.value_hartree === 'number') {
      lines.push(`能量点 ${r.node} = ${formatEnergy(r.value_hartree)} Ha (${r.backend_kind ?? '—'}${r.relation ? ', ' + r.relation : ''})`);
    }
  }
  if (summary.decision) lines.push(`流水线决策：${summary.decision}${summary.reason ? '（' + summary.reason + '）' : ''}`);
  return lines;
}

/** 变体切换芯片：同分子、仅参数不同的多次运行之间切换。 */
function VariantChips({
  runs,
  activeRunId,
  onSelect,
}: {
  runs: ChemflowMoleculeSummary[];
  activeRunId: string;
  onSelect: (runId: string) => void;
}): JSX.Element {
  return (
    <div className="variant-chips" data-testid="variant-chips">
      {runs.map((r) => (
        <button
          key={r.run_id}
          type="button"
          className={`variant-chip${r.run_id === activeRunId ? ' is-active' : ''}`}
          onClick={() => onSelect(r.run_id)}
          title={`${formulaOf(r)} · ${variantLabel(r)}`}
        >
          {variantLabel(r)}
        </button>
      ))}
    </div>
  );
}

export function TrajectoryPage(): JSX.Element {
  const t = useTranslate();
  const focusRunId = useUiStore((s) => s.focusRunId);
  const focusReport = useUiStore((s) => s.focusReport);
  const trajRefreshNonce = useUiStore((s) => s.trajRefreshNonce);
  const setTrajOps = useUiStore((s) => s.setTrajOps);
  const [runs, setRuns] = useState<ChemflowMoleculeSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<ChemflowMoleculeDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<DetailTab>('pipeline');
  const [interpBusy, setInterpBusy] = useState(false);
  const [reportGroups, setReportGroups] = useState<ReportGroup[]>([]);
  const [selectedReportKey, setSelectedReportKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await getApi().listChemflowMolecules();
      setRuns(list);
      if (list.length > 0) {
        setSelected((prev) => prev ?? list[0].run_id);
      } else {
        setSelected(null);
        setDetail(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  /** 会话里的计算结果（messages.artifacts）与分子轨迹合并展示。 */
  const loadReports = useCallback(async () => {
    try {
      const conversations = await getApi().listConversations(100);
      const details = await Promise.allSettled(
        conversations.map((c) => getApi().getConversation(c.id)),
      );
      const groups: ReportGroup[] = [];
      for (const item of details) {
        if (item.status !== 'fulfilled') continue;
        const conv = item.value;
        const messages = conv.messages ?? [];
        const allArts = messages.flatMap((m) => (Array.isArray(m.artifacts) ? m.artifacts : []));
        const relatedCode = allArts.find((a) => a?.type === 'code') ?? null;
        for (const m of messages) {
          const arts = (Array.isArray(m.artifacts) ? m.artifacts : []).filter(
            (a): a is Artifact => Boolean(a) && typeof a === 'object'
              && ['molecule', 'series', 'result', 'code'].includes(a.type),
          );
          if (arts.length === 0) continue;
          const named = arts.find((a) => a.title && a.title.trim())?.title
            ?? arts.find((a) => a.type === 'series')?.title ?? '';
          groups.push({
            conversationId: conv.id,
            messageId: m.id,
            title: named.replace(/(计算结果|结果曲线)$/, '').trim() || '计算结果',
            artifacts: arts,
            relatedCode,
          });
        }
      }
      setReportGroups(dedupeReportGroups(groups));
    } catch {
      // 报告加载失败不阻断轨迹浏览
    }
  }, []);

  useEffect(() => {
    void load();
    void loadReports();
  }, [load, loadReports]);

  // v1.69：顶栏刷新图标 → bumpTrajRefresh() 自增 nonce，触发重新加载
  useEffect(() => {
    if (trajRefreshNonce === 0) return;
    void load();
    void loadReports();
  }, [trajRefreshNonce, load, loadReports]);

  /**
   * 删除单条轨迹：确认后调 DELETE → 清空选中并刷新列表。
   * 失败行为：错误进入页内错误条（后端 404 表示记录已不存在/不属于本租户）。
   */
  const removeRun = useCallback(
    async (runId: string) => {
      if (!window.confirm(t('trajectory.confirmDelete', { run: runId }))) return;
      try {
        await getApi().deleteChemflowMolecule(runId);
        setSelected((prev) => (prev === runId ? null : prev));
        setDetail((prev) => (prev && prev.run_id === runId ? null : prev));
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [load, t],
  );

  /** 清空本租户的全部旧记录（旧参数/旧活性空间的历史运行）。 */
  const clearAll = useCallback(async () => {
    if (!window.confirm(t('trajectory.confirmClear'))) return;
    try {
      await getApi().clearChemflowMolecules();
      setSelected(null);
      setDetail(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [load, t]);

  // 深链定位：focusRunId 命中已加载列表时自动选中该条（#/trajectories?run=xxx）。
  useEffect(() => {
    if (!focusRunId) return;
    if (runs.some((r) => r.run_id === focusRunId)) setSelected(focusRunId);
  }, [focusRunId, runs]);
  useEffect(() => {
    if (!focusReport?.conversationId || reportGroups.length === 0) return;
    const hit = (focusReport.artifactId
      ? reportGroups.find((g) => g.conversationId === focusReport.conversationId
          && g.artifacts.some((a) => a.id === focusReport.artifactId))
      : null)
      ?? reportGroups.find((g) => g.conversationId === focusReport.conversationId
          && (!focusReport.messageId || g.messageId === focusReport.messageId))
      ?? reportGroups.find((g) => g.conversationId === focusReport.conversationId);
    if (hit) {
      setSelectedReportKey(`${hit.conversationId}:${hit.messageId}`);
      setSelected(null);
    }
  }, [focusReport, reportGroups]);


  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    getApi()
      .getChemflowMolecule(selected)
      .then((data) => {
        if (!cancelled) setDetail(data);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  const activeReport = useMemo(
    () => reportGroups.find((g) => `${g.conversationId}:${g.messageId}` === selectedReportKey) ?? null,
    [reportGroups, selectedReportKey],
  );
  const groups = useMemo(() => groupRuns(runs), [runs]);
  const summary: ChemflowMoleculeSummary | null =
    detail ?? runs.find((r) => r.run_id === selected) ?? null;
  const results: ChemflowMoleculeResult[] = detail?.results ?? summary?.results ?? [];
  const selectedGroup = useMemo(
    () => groups.find((g) => g.runs.some((r) => r.run_id === selected)) ?? null,
    [groups, selected],
  );

  // v1.70：把「清空旧记录 / 让 Agent 解读结果 / 删除此记录」注册给顶栏图标组
  useEffect(() => {
    if (activeReport) {
      setTrajOps(null);
      return;
    }
    setTrajOps({
      canClear: runs.length > 0,
      canInterpret: Boolean(summary) && !interpBusy,
      canDelete: Boolean(summary),
      busy: interpBusy,
      clear: () => void clearAll(),
      interpret: () => {
        if (!summary || interpBusy) return;
        setInterpBusy(true);
        void interpretViaAgent(`解读 ${formulaOf(summary)} 结果`, moleculeContextLines(detail, summary))
          .catch((err) => setError(err instanceof Error ? err.message : String(err)))
          .finally(() => setInterpBusy(false));
      },
      remove: () => {
        if (summary) void removeRun(summary.run_id);
      },
    });
    return () => setTrajOps(null);
  }, [runs.length, summary, detail, interpBusy, clearAll, removeRun, setTrajOps, activeReport]);

  const tabs: Array<{ id: DetailTab; label: string }> = [
    { id: 'pipeline', label: t('trajectory.tabPipeline') },
    { id: 'energy', label: t('trajectory.tabEnergy') },
    { id: 'vqe', label: t('trajectory.tabVqe') },
    { id: 'cost', label: t('trajectory.tabCost') },
    { id: 'qpu', label: t('trajectory.tabQpu') },
    { id: 'report', label: t('trajectory.tabReport') },
  ];

  return (
    <section className="trajectory-page" data-testid="trajectory-page" aria-label={t('trajectory.title')}>
      <div className="trajectory-page__inner">
        <header className="trajectory-page__header">
          <div>
            <h2 className="trajectory-page__title">{t('trajectory.title')}</h2>
            <p className="trajectory-page__subtitle">
              {t('trajectory.subtitle', { count: runs.length })} · {t('trajectory.reportCount', { count: reportGroups.length })}
            </p>
          </div>
          {/* v1.70：清空旧记录 / 解读 / 删除 三个动作已移到顶栏图标组（见 TopBar） */}
        </header>

        {error ? (
          <div className="trajectory-page__error" role="alert" data-testid="trajectory-error">
            {error}
          </div>
        ) : null}

        {runs.length === 0 && reportGroups.length === 0 && !loading ? (
          <div className="trajectory-page__empty" data-testid="trajectory-empty">
            {t('trajectory.empty')}
          </div>
        ) : (
          <div className="trajectory-page__body">
            {/* 左：按分子分组列出（同分子变体可切换） */}
            <aside className="trajectory-nav">
              <div className="trajectory-nav__group">
                <span className="trajectory-nav__label">{t('trajectory.molecules')}</span>
                <ul className="trajectory-nav__list" data-testid="molecule-list">
                  {groups.map((group) => (
                    <li key={group.key} className="trajectory-nav__mol">
                      {group.runs.length === 1 ? (
                        <button
                          type="button"
                          className={`trajectory-nav__btn${group.runs[0].run_id === selected ? ' is-active' : ''}`}
                          onClick={() => { setSelectedReportKey(null); setSelected(group.runs[0].run_id); }}
                          title={group.runs[0].molecule}
                        >
                          <span className="trajectory-nav__formula">{group.formula}</span>
                          <span className={`decision-badge ${decisionClass(group.runs[0].decision)}`}>
                            {group.runs[0].decision ?? '—'}
                          </span>
                        </button>
                      ) : (
                        <>
                          <span className="trajectory-nav__formula trajectory-nav__formula--group">
                            {group.formula}
                          </span>
                          {group.runs.map((r) => (
                            <button
                              key={r.run_id}
                              type="button"
                              className={`trajectory-nav__btn trajectory-nav__btn--variant${r.run_id === selected ? ' is-active' : ''}`}
                              onClick={() => { setSelectedReportKey(null); setSelected(r.run_id); }}
                              title={`${group.formula} · ${variantLabel(r)}`}
                            >
                              <span className="trajectory-nav__formula">{variantLabel(r)}</span>
                              <span className={`decision-badge ${decisionClass(r.decision)}`}>
                                {r.decision ?? '—'}
                              </span>
                            </button>
                          ))}
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
              {reportGroups.length > 0 ? (
                <div className="trajectory-nav__group">
                  <span className="trajectory-nav__label">{t('report.resultList')}</span>
                  <ul className="trajectory-nav__list" data-testid="merged-report-list">
                    {reportGroups.map((g) => {
                      const key = `${g.conversationId}:${g.messageId}`;
                      return (
                        <li key={key} className="trajectory-nav__mol">
                          <button
                            type="button"
                            className={`trajectory-nav__btn${key === selectedReportKey ? ' is-active' : ''}`}
                            onClick={() => { setSelectedReportKey(key); setSelected(null); setDetail(null); }}
                            title={g.title}
                          >
                            <span className="trajectory-nav__formula truncate">{g.title}</span>
                            <span className="decision-badge is-accept">{t('artifact.type.result')}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
            </aside>

            {/* 右：整条流水线或选中的计算报告（按标签拆分） */}
            <div className="trajectory-detail" data-testid="trajectory-detail">
              {activeReport ? (
                <ReportDetail group={activeReport} />
              ) : summary ? (
                <>
                  <div className="trajectory-detail__summary">
                    <div className="trajectory-detail__facts">
                      <span className="trajectory-detail__formula">{formulaOf(summary)}</span>
                      <span className={`decision-badge ${decisionClass(summary.decision)}`}>
                        {summary.decision ?? '—'}
                      </span>
                      <span className="mono">
                        {summary.active
                          ? `active ${summary.active.n_elec}e/${summary.active.n_orb}o`
                          : ''}
                      </span>
                      <span className="mono">basis {summary.basis ?? '—'}</span>
                      <span className="mono">{t('trajectory.charge')} {summary.charge ?? 0}</span>
                    </div>
                    {detail?.active_provenance ? (
                      <p
                        className="trajectory-detail__provenance"
                        data-testid="active-provenance"
                        title="活性空间口径（按真实价电子数自动选择）"
                      >
                        {detail.active_provenance}
                      </p>
                    ) : null}
                    {selectedGroup && selectedGroup.runs.length > 1 ? (
                      <VariantChips
                        runs={selectedGroup.runs}
                        activeRunId={summary.run_id}
                        onSelect={setSelected}
                      />
                    ) : null}
                    {summary.reason ? (
                      <p className="trajectory-detail__reason">
                        {t('trajectory.reason')}: {summary.reason}
                      </p>
                    ) : null}
                  </div>

                  {/* 标签页：把长详情拆成小页面 */}
                  <div className="detail-tabs" role="tablist" data-testid="detail-tabs">
                    {tabs.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={tab === item.id}
                        className={`detail-tab${tab === item.id ? ' is-active' : ''}`}
                        data-testid={`tab-${item.id}`}
                        title={item.label}
                        onClick={() => setTab(item.id)}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>

                  {tab === 'pipeline' ? (
                    <div className="detail-tab__panel" data-testid="tab-panel-pipeline">
                      <div className="trajectory-detail__block">
                        <h3 className="trajectory-detail__block-title">{t('trajectory.activeSpace')} / {t('trajectory.spent')}</h3>
                        <dl className="trajectory-detail__grid">
                          <div><dt>basis</dt><dd className="mono">{summary.basis ?? '—'}</dd></div>
                          <div><dt>{t('trajectory.charge')}</dt><dd className="mono">{summary.charge ?? 0}</dd></div>
                          <div><dt>{t('trajectory.spent')}</dt><dd className="mono">{spentText(summary.spent)}</dd></div>
                          <div><dt>duration</dt><dd className="mono">{typeof summary.duration_s === 'number' ? `${summary.duration_s.toFixed(2)}s` : '—'}</dd></div>
                        </dl>
                      </div>
                      <div className="trajectory-detail__block">
                        <h3 className="trajectory-detail__block-title">{t('trajectory.stages')}</h3>
                        <ol className="pipeline-stages" data-testid="pipeline-stages">
                          {(detail?.roles ?? []).map((step, i) => (
                            <li key={i} className="pipeline-stages__item">
                              <span className="pipeline-stages__dot" />
                              <div className="pipeline-stages__body">
                                <span className="pipeline-stages__role">{step.role_label ?? step.role}</span>
                                <span className="pipeline-stages__state">{step.state_label ?? step.state}</span>
                              </div>
                            </li>
                          ))}
                          {detail && detail.roles.length === 0 ? (
                            <li className="pipeline-stages__empty">{t('trajectory.noSteps')}</li>
                          ) : null}
                        </ol>
                      </div>
                    </div>
                  ) : null}

                  {tab === 'energy' ? (
                    <div className="detail-tab__panel" data-testid="tab-panel-energy">
                      <div className="trajectory-detail__block">
                        <h3 className="trajectory-detail__block-title">{t('trajectory.energies')}</h3>
                        <div className="energy-table-wrap">
                          <table className="energy-table" data-testid="energy-results">
                            <thead>
                              <tr>
                                <th>{t('trajectory.node')}</th>
                                <th>{t('trajectory.value')}</th>
                                <th>{t('trajectory.relation')}</th>
                                <th>{t('trajectory.backend')}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {results.map((r) => (
                                <tr key={r.node}>
                                  <td className="mono">{r.node}</td>
                                  <td className="mono">{formatEnergy(r.value_hartree)}</td>
                                  <td className="mono">{r.relation ?? '—'}</td>
                                  <td className="mono">{r.backend_kind ?? '—'}</td>
                                </tr>
                              ))}
                              {results.length === 0 ? (
                                <tr><td colSpan={4} className="energy-table__empty">{t('trajectory.noSteps')}</td></tr>
                              ) : null}
                            </tbody>
                          </table>
                        </div>
                      </div>
                      {detail?.scan?.series?.length ? (
                        <div className="trajectory-detail__block">
                          <h3 className="trajectory-detail__block-title">{t('trajectory.pesTitle')}</h3>
                          {detail.scan.compute ? (
                            <p className="trajectory-detail__reason" data-testid="pes-compute">
                              {t('trajectory.computeNode')}: <span className="mono">{computeText(detail.scan.compute)}</span>
                            </p>
                          ) : null}
                          <EnergyCurveChart
                            series={detail.scan.series}
                            measuredEnergy={detail.vqe?.sampling?.measured_energy_hartree ?? null}
                            equilibriumDistance={detail.scan.coordinate?.equilibrium_distance_angstrom ?? null}
                          />
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {tab === 'vqe' ? (
                    <div className="detail-tab__panel" data-testid="tab-panel-vqe">
                      {detail?.vqe ? (
                        <VqeBlock vqe={detail.vqe} />
                      ) : (
                        <div className="trajectory-detail__report-empty">{t('trajectory.vqeError')}</div>
                      )}
                    </div>
                  ) : null}

                  {tab === 'cost' ? (
                    <div className="detail-tab__panel" data-testid="tab-panel-cost">
                      {detail?.cost_curve ? (
                        <CostCurveBlock curve={detail.cost_curve} />
                      ) : (
                        <div className="trajectory-detail__report-empty">{t('trajectory.noCurve')}</div>
                      )}
                    </div>
                  ) : null}

                  {tab === 'qpu' ? (
                    <div className="detail-tab__panel" data-testid="tab-panel-qpu">
                      {summary ? (
                        <QpuPanel
                          runId={summary.run_id}
                          hasCircuit={Boolean(detail?.vqe?.circuit?.operations?.length)}
                          gates={detail?.vqe?.n_gates ?? detail?.vqe?.circuit?.operations?.length ?? null}
                        />
                      ) : null}
                    </div>
                  ) : null}

                  {tab === 'report' ? (
                    <div className="detail-tab__panel" data-testid="tab-panel-report">
                      <div className="trajectory-detail__block">
                        <h3 className="trajectory-detail__block-title">{t('trajectory.report')}</h3>
                        {detail?.report ? (
                          <div className="trajectory-detail__report" data-testid="report">
                            <MarkdownContent content={detail.report} />
                          </div>
                        ) : (
                          <div className="trajectory-detail__report-empty">{t('trajectory.noReport')}</div>
                        )}
                      </div>
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="trajectory-page__empty">{t('trajectory.selectPrompt')}</div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
