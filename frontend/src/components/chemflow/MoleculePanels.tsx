/**
 * MoleculePanels.tsx —— 分子详情里的纯展示分块（无 store 依赖，便于单独测试）。
 *
 * 含三块：
 *  1. ``ConvergenceChart``：VQE 收敛曲线（能量 vs 迭代，纯 SVG）；
 *  2. ``VqeBlock``：HF/VQE/FCI 能量、关联能回收、收敛曲线、UCCSD 门线路、GPU 采样；
 *  3. ``CostCurveBlock`` + ``CostCurveChart``：成本标度曲线与幂律拟合。
 *
 * Props 契约：全部数据来自 props（由 TrajectoryPage 从 REST 详情注入）；
 * 缺失字段降级为 `—`，不猜测、不补零。
 */
import { useState } from 'react';
import { useTranslate } from '../../i18n';
import { CircuitCanvas } from '../viz/CircuitCanvas';
import type { ChemflowCostCurve, ChemflowCostFit, ChemflowCostPoint, ChemflowCompute, ChemflowVariantSampling, ChemflowVqe } from '../../types/domain';

/** 计算节点展示（GPU/CPU + 耗时）。 */
export function computeText(c?: ChemflowCompute | null): string {
  if (!c) return '—';
  const parts: string[] = [];
  parts.push(c.node ?? (c.fallback ? 'cpu-local' : '—'));
  if (c.host) parts.push(c.host);
  if (typeof c.cpu_count === 'number' && c.cpu_count) parts.push(`${c.cpu_count} cores`);
  if (typeof c.duration_s === 'number') parts.push(`${c.duration_s}s`);
  return parts.join(' · ');
}

/** 能量格式化（Hartree，6 位小数）。 */
function formatEnergy(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(6) : '—';
}

/** 收敛曲线（能量 vs 迭代），纯 SVG。 */
export function ConvergenceChart({ values }: { values: number[] }): JSX.Element {
  const width = 560;
  const height = 140;
  const pad = { left: 64, right: 12, top: 12, bottom: 22 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const vals = values.filter((v) => Number.isFinite(v));
  if (vals.length < 2) return <div className="vqe-curve__empty">—</div>;
  const yMin = Math.min(...vals);
  const yMax = Math.max(...vals);
  const ySpan = yMax - yMin || 1;
  const sx = (i: number) => pad.left + (i / (vals.length - 1)) * innerW;
  const sy = (v: number) => pad.top + (1 - (v - yMin) / ySpan) * innerH;
  const pts = vals.map((v, i) => `${sx(i)},${sy(v)}`).join(' ');
  return (
    <svg className="vqe-curve__svg" viewBox={`0 0 ${width} ${height}`} role="img" data-testid="vqe-curve">
      <line x1={pad.left} x2={pad.left} y1={pad.top} y2={height - pad.bottom} className="vqe-curve__axis" />
      <line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} className="vqe-curve__axis" />
      <polyline points={pts} fill="none" stroke="var(--accent-cyan)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      {vals.map((v, i) => (
        <circle key={i} cx={sx(i)} cy={sy(v)} r={2} fill="var(--accent-cyan)" />
      ))}
      <text x={pad.left - 8} y={pad.top + 4} textAnchor="end" className="vqe-curve__tick">{yMax.toFixed(4)}</text>
      <text x={pad.left - 8} y={height - pad.bottom} textAnchor="end" className="vqe-curve__tick">{yMin.toFixed(4)}</text>
    </svg>
  );
}

/** VQE 分块：HF/VQE/FCI 能量 + 关联回收 + 收敛曲线 + 生成的 UCCSD 线路 + GPU 采样。 */
interface CircuitVariant {
  key: string;
  label: string;
  circuit: { qubits?: number; operations?: Array<Record<string, unknown>> };
  gates: number | null;
  note: string | null;
  kind?: string | null;
}

/** 单条线路自己的有限 shots 采样摘要（电路不同 → 结果不同，附复用提示）。 */
function VariantSamplingLine({ label, sv }: { label: string; sv: ChemflowVariantSampling }): JSX.Element {
  const t = useTranslate();
  const e = sv.measured_energy_hartree;
  return (
    <div className="variant-sampling" data-testid={`variant-sampling-${sv.variant}`}>
      <span className="vqe-curve__title">{t('trajectory.variantSamplingTitle')} · {label}</span>
      {sv.ok ? (
        <>
          <dl className="trajectory-detail__grid">
            <div><dt>{t('trajectory.measuredEnergy')}</dt><dd className="mono">{formatEnergy(e)}{typeof sv.energy_stderr_hartree === 'number' ? ` ± ${sv.energy_stderr_hartree.toExponential(1)}` : ''}</dd></div>
            <div><dt>{t('trajectory.hfProb')}</dt><dd className="mono">{typeof sv.hf_state_probability === 'number' ? `${(sv.hf_state_probability * 100).toFixed(1)}%` : '—'}</dd></div>
            <div><dt>{t('trajectory.deltaVsVqe')}</dt><dd className="mono">{typeof sv.delta_vs_vqe === 'number' ? `${(sv.delta_vs_vqe * 1000).toFixed(3)} mHa` : '—'}</dd></div>
            <div><dt>{t('trajectory.gates')}</dt><dd className="mono">{sv.gate_count ?? '—'}</dd></div>
            <div><dt>{t('trajectory.device')}</dt><dd className="mono">{sv.device ?? '—'}{sv.node_id ? ` · ${sv.node_id}` : ''}</dd></div>
          </dl>
          {sv.reused_from ? (
            <p className="trajectory-detail__reason" data-testid="variant-sampling-reused">
              {t('trajectory.variantReused').replace('{from}', sv.reused_from)}
            </p>
          ) : null}
        </>
      ) : (
        <div className="trajectory-detail__report-empty">{t('trajectory.samplingError')}: {sv.error ?? '—'}</div>
      )}
    </div>
  );
}

/** 多线路采样对照表：每行一条电路（ansatz/min/lean）各自的实测结果，证明「电路不同→结果不同」。 */
function VariantSamplingTable({ variants }: { variants: Record<string, ChemflowVariantSampling> }): JSX.Element {
  const t = useTranslate();
  const order = ['ansatz', 'min', 'lean'];
  const rows = Object.values(variants).sort(
    (a, b) => order.indexOf(a.variant) - order.indexOf(b.variant),
  );
  const labelOf = (k: string) =>
    k === 'ansatz' ? t('trajectory.circuitVariantAnsatz')
      : k === 'min' ? t('trajectory.circuitMinBadge')
        : k === 'lean' ? t('trajectory.circuitLeanBadge') : k;
  return (
    <div className="vqe-sampling">
      <span className="vqe-curve__title">{t('trajectory.variantSamplingTable')}</span>
      <div className="energy-table-wrap">
        <table className="energy-table" data-testid="variant-sampling-table">
          <thead>
            <tr>
              <th>{t('trajectory.circuitColTag')}</th>
              <th>{t('trajectory.circuitColGates')}</th>
              <th>{t('trajectory.measuredEnergy')}</th>
              <th>{t('trajectory.deltaVsVqe')}</th>
              <th>{t('trajectory.hfProb')}</th>
              <th>{t('trajectory.device')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((sv) => (
              <tr key={sv.variant}>
                <td className="mono">{labelOf(sv.variant)}{sv.reused_from ? ` (=${sv.reused_from})` : ''}</td>
                <td className="mono">{sv.gate_count ?? '—'}</td>
                <td className="mono">{sv.ok ? formatEnergy(sv.measured_energy_hartree) : (sv.error ?? '—')}</td>
                <td className="mono">{typeof sv.delta_vs_vqe === 'number' ? `${(sv.delta_vs_vqe * 1000).toFixed(3)} mHa` : '—'}</td>
                <td className="mono">{typeof sv.hf_state_probability === 'number' ? `${(sv.hf_state_probability * 100).toFixed(1)}%` : '—'}</td>
                <td className="mono">{sv.device ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="trajectory-detail__reason">{t('trajectory.variantSamplingNote')}</p>
    </div>
  );
}

/**
 * 电路多视图：把同一 VQE 收敛态的**多种线路**（拟设本体 / 最小等价 / 高压缩抗噪）
 * 并列可切换，默认显示**最抗噪**的那条（lean > min > ansatz），让用户直观看到
 * 「门数从 81 压到 38/3」的降噪效果，而不是只看到原始拟设。
 */
function CircuitVariants({ vqe }: { vqe: ChemflowVqe }): JSX.Element {
  const t = useTranslate();
  const variants: CircuitVariant[] = [];
  if (vqe.circuit && (vqe.circuit.operations?.length ?? 0) > 0) {
    variants.push({
      key: 'ansatz',
      label: t('trajectory.circuitVariantAnsatz'),
      circuit: vqe.circuit,
      gates: vqe.n_gates ?? vqe.circuit.operations?.length ?? null,
      note: null,
      kind: vqe.circuit_kind ?? null,
    });
  }
  // lean 一律显示：优先用后端导出的 circuit_lean；缺省（=与 min 相同，已是抗噪下限）
  // 就回退到 min（再退到拟设本体），并用备注说明“lean 即当前最省线路”。
  const hasLean = Boolean(vqe.circuit_lean && (vqe.circuit_lean.operations?.length ?? 0) > 0);
  const leanCircuit = hasLean
    ? vqe.circuit_lean!
    : (vqe.circuit_min && (vqe.circuit_min.operations?.length ?? 0) > 0 ? vqe.circuit_min : null);
  if (leanCircuit && (leanCircuit.operations?.length ?? 0) > 0) {
    const aliasNote = hasLean
      ? (vqe.circuit_lean_note ?? null)
      : (vqe.circuit_lean_note ?? t('trajectory.circuitLeanAliasNote'));
    variants.push({
      key: 'lean',
      label: t('trajectory.circuitLeanBadge'),
      circuit: leanCircuit,
      gates: vqe.circuit_lean_gates ?? vqe.circuit_min_gates ?? leanCircuit.operations?.length ?? null,
      note: aliasNote,
    });
  }
  if (vqe.circuit_min && (vqe.circuit_min.operations?.length ?? 0) > 0) {
    variants.push({
      key: 'min',
      label: t('trajectory.circuitMinBadge'),
      circuit: vqe.circuit_min,
      gates: vqe.circuit_min_gates ?? vqe.circuit_min.operations?.length ?? null,
      note: vqe.circuit_min_note ?? null,
    });
  }
  const preferred =
    variants.find((v) => v.key === 'lean') ??
    variants.find((v) => v.key === 'min') ??
    variants[0];
  const [sel, setSel] = useState<string>(preferred?.key ?? 'ansatz');
  const active = variants.find((v) => v.key === sel) ?? preferred;

  if (!active) {
    return (
      <p className="trajectory-detail__reason" data-testid="vqe-circuit-note">
        {vqe.circuit_note
          ?? '该活性空间下未导出门电路（状态制备合成保真度不足）；VQE 能量、收敛曲线与 PES 曲线均有效，有限 shots 采样由真实优化态矢量完成。'}
      </p>
    );
  }

  return (
    <div className="vqe-curve" data-testid="vqe-circuit">
      <span className="vqe-curve__title">
        {t('trajectory.circuitTitle')} · {active.circuit.qubits ?? vqe.n_qubits ?? '—'} qubits /{' '}
        {active.gates ?? '—'} gates
        {active.kind ? (
          <span className="circuit-kind-badge" data-testid="circuit-kind">
            {active.kind === 'uccsd-ansatz'
              ? 'UCCSD 变分拟设（θ 为优化值）'
              : active.kind === 'state-prep'
                ? '态制备线路（收敛态编译）'
                : active.kind}
          </span>
        ) : null}
      </span>
      {variants.length > 1 ? (
        <div className="variant-chips" data-testid="circuit-variant-chips">
          {variants.map((v) => (
            <button
              key={v.key}
              type="button"
              className={`variant-chip${v.key === sel ? ' is-active' : ''}`}
              onClick={() => setSel(v.key)}
              data-testid={`circuit-variant-${v.key}`}
            >
              {v.label}
              {typeof v.gates === 'number' ? ` · ${v.gates}门` : ''}
            </button>
          ))}
        </div>
      ) : null}
      <div className="circuit-scroll">
        <CircuitCanvas payload={active.circuit} />
      </div>
      {active.note ? (
        <p className="trajectory-detail__reason" data-testid="vqe-circuit-variant-note">
          {active.note}
        </p>
      ) : null}
      {vqe.sampling_variants?.[active.key] ? (
        <VariantSamplingLine
          label={active.label}
          sv={vqe.sampling_variants[active.key]}
        />
      ) : null}
      {(vqe.circuit_metrics?.length ?? 0) > 0 ? (
        <div className="energy-table-wrap">
          <table className="energy-table" data-testid="vqe-circuit-metrics">
            <thead>
              <tr>
                <th>{t('trajectory.circuitColTag')}</th>
                <th>{t('trajectory.circuitColTwoQubit')}</th>
                <th>{t('trajectory.circuitColGates')}</th>
                <th>{t('trajectory.circuitColDepth')}</th>
                <th>{t('trajectory.circuitColFidelity')}</th>
                <th>{t('trajectory.circuitColDeltaE')}</th>
              </tr>
            </thead>
            <tbody>
              {(vqe.circuit_metrics ?? []).map((m) => (
                <tr key={m.tag}>
                  <td className="mono">{m.tag}</td>
                  <td className="mono">{m.two_qubit}</td>
                  <td className="mono">{m.gates}</td>
                  <td className="mono">{m.depth}</td>
                  <td className="mono">{m.fidelity.toFixed(6)}</td>
                  <td className="mono">
                    {typeof m.delta_energy_hartree === 'number'
                      ? `${(m.delta_energy_hartree * 1000).toFixed(3)} mHa`
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

export function VqeBlock({ vqe }: { vqe: ChemflowVqe }): JSX.Element {
  const t = useTranslate();
  if (!vqe.ok) {
    return (
      <div className="trajectory-detail__block">
        <h3 className="trajectory-detail__block-title">{t('trajectory.vqeTitle')}</h3>
        <div className="trajectory-detail__report-empty">
          {t('trajectory.vqeError')}: {vqe.error ?? '—'}
        </div>
      </div>
    );
  }
  const recovered =
    typeof vqe.correlation_recovered === 'number'
      ? `${(vqe.correlation_recovered * 100).toFixed(1)}%`
      : '—';
  return (
    <div className="trajectory-detail__block">
      <h3 className="trajectory-detail__block-title">{t('trajectory.vqeTitle')}</h3>
      <dl className="trajectory-detail__grid">
        <div><dt>{t('trajectory.vqeHf')}</dt><dd className="mono">{formatEnergy(vqe.hf_energy)}</dd></div>
        <div><dt>{t('trajectory.vqeEnergy')}</dt><dd className="mono">{formatEnergy(vqe.vqe_energy)}</dd></div>
        <div><dt>{t('trajectory.vqeFci')}</dt><dd className="mono">{formatEnergy(vqe.fci_energy)}</dd></div>
        <div><dt>{t('trajectory.recovered')}</dt><dd className="mono">{recovered}</dd></div>
        <div><dt>{t('trajectory.qubits')}</dt><dd className="mono">{vqe.n_qubits ?? '—'}</dd></div>
        <div><dt>{t('trajectory.params')}</dt><dd className="mono">{vqe.n_params ?? '—'}</dd></div>
        <div><dt>{t('trajectory.iterations')}</dt><dd className="mono">{vqe.iterations ?? '—'}</dd></div>
        <div><dt>status</dt><dd className="mono">{vqe.converged ? t('trajectory.converged') : t('trajectory.notConverged')}</dd></div>
      </dl>
      {vqe.compute ? (
        <p className="trajectory-detail__reason" data-testid="vqe-compute">
          {t('trajectory.computeNode')}: <span className="mono">{computeText(vqe.compute)}</span>
        </p>
      ) : null}
      <div className="vqe-curve">
        <span className="vqe-curve__title">{t('trajectory.convergence')}</span>
        <ConvergenceChart values={vqe.energy_history ?? []} />
      </div>
      <CircuitVariants vqe={vqe} />
      {vqe.sampling_variants && Object.keys(vqe.sampling_variants).length > 0 ? (
        <VariantSamplingTable variants={vqe.sampling_variants} />
      ) : null}
      {vqe.sampling && !(vqe.sampling_variants && Object.keys(vqe.sampling_variants).length > 0) ? (
        <div className="vqe-sampling">
          <span className="vqe-curve__title">{t('trajectory.gpuSampling')}</span>
          {vqe.sampling.ok ? (
            <>
              <dl className="trajectory-detail__grid">
                <div><dt>{t('trajectory.device')}</dt><dd className="mono">{vqe.sampling.device ? `${vqe.sampling.device}${vqe.sampling.backend ? ` · ${vqe.sampling.backend.toUpperCase()}` : ''}` : '—'}</dd></div>
                <div><dt>{t('trajectory.node')}</dt><dd className="mono">{vqe.sampling.node_id ?? '—'}</dd></div>
                <div><dt>{t('trajectory.shots')}</dt><dd className="mono">{vqe.sampling.shots ?? '—'}{vqe.sampling.n_groups ? ` × ${vqe.sampling.n_groups} ${t('trajectory.pauliGroups')}` : (vqe.sampling.n_terms ? ` × ${vqe.sampling.n_terms} ${t('trajectory.pauliTerms')}` : '')}</dd></div>
                <div><dt>{t('trajectory.pauliTermsTotal')}</dt><dd className="mono">{vqe.sampling.n_terms ?? '—'}</dd></div>
                <div><dt>{t('trajectory.gates')}</dt><dd className="mono">{vqe.sampling.gate_count ?? '—'}</dd></div>
                <div><dt>{t('trajectory.measuredEnergy')}</dt><dd className="mono">{formatEnergy(vqe.sampling.measured_energy_hartree)}{typeof vqe.sampling.energy_stderr_hartree === 'number' ? ` ± ${vqe.sampling.energy_stderr_hartree.toExponential(1)}` : ''}</dd></div>
                <div><dt>{t('trajectory.sampledCorrelation')}</dt><dd className="mono">{typeof vqe.sampling.sampled_correlation_energy_hartree === 'number' ? vqe.sampling.sampled_correlation_energy_hartree.toFixed(6) : '—'}{typeof vqe.sampling.sampled_correlation_recovered === 'number' ? ` (${(vqe.sampling.sampled_correlation_recovered * 100).toFixed(1)}%)` : ''}</dd></div>
                <div><dt>{t('trajectory.hfProb')}</dt><dd className="mono">{typeof vqe.sampling.hf_state_probability === 'number' ? `${(vqe.sampling.hf_state_probability * 100).toFixed(1)}%` : '—'}</dd></div>
                <div><dt>{t('trajectory.deltaVsVqe')}</dt><dd className="mono">{typeof vqe.sampling.delta_vs_vqe === 'number' ? vqe.sampling.delta_vs_vqe.toExponential(2) : '—'}</dd></div>
              </dl>
              {(vqe.sampling.top_determinants?.length ?? 0) > 0 ? (
                <div className="energy-table-wrap">
                  <table className="energy-table" data-testid="vqe-determinants">
                    <thead><tr><th>{t('trajectory.detBitstring')}</th><th>{t('trajectory.detProb')}</th></tr></thead>
                    <tbody>
                      {(vqe.sampling.top_determinants ?? []).slice(0, 6).map((d) => (
                        <tr key={d.bitstring}><td className="mono">{d.bitstring}</td><td className="mono">{(d.probability * 100).toFixed(1)}%</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
              <p className="trajectory-detail__reason">{t('trajectory.samplingNote')}</p>
            </>
          ) : (
            <div className="trajectory-detail__report-empty">{t('trajectory.samplingError')}: {vqe.sampling.error ?? '—'}</div>
          )}
        </div>
      ) : null}
      {vqe.method_note ? <p className="trajectory-detail__reason">{vqe.method_note}</p> : null}
    </div>
  );
}

/** 成本曲线（log–log：n_determinants vs wall_s）+ 幂律拟合线，纯 SVG（无图表库）。 */
export function CostCurveChart({ points, fit }: {
  points: ChemflowCostPoint[];
  fit?: ChemflowCostFit | null;
}): JSX.Element {
  const width = 560;
  const height = 190;
  const pad = { left: 66, right: 18, top: 16, bottom: 30 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const valid = points.filter(
    (p) => typeof p.n_determinants === 'number' && (p.n_determinants ?? 0) > 0
      && typeof p.wall_s === 'number' && (p.wall_s ?? 0) > 0,
  );
  if (valid.length < 1) return <div className="vqe-curve__empty">—</div>;
  const xs = valid.map((p) => Math.log10(p.n_determinants as number));
  const ys = valid.map((p) => Math.log10(p.wall_s as number));
  let xMin = Math.min(...xs);
  let xMax = Math.max(...xs);
  const lineAt = fit ? (x: number) => Math.log10(fit.prefactor) + fit.exponent * x : null;
  const ySamples = [...ys];
  if (lineAt && xMax > xMin) ySamples.push(lineAt(xMin), lineAt(xMax));
  let yMin = Math.min(...ySamples);
  let yMax = Math.max(...ySamples);
  if (xMax - xMin < 1e-9) { xMin -= 0.25; xMax += 0.25; }
  if (yMax - yMin < 1e-9) { yMin -= 0.25; yMax += 0.25; }
  const sx = (x: number) => pad.left + ((x - xMin) / (xMax - xMin)) * innerW;
  const sy = (y: number) => pad.top + (1 - (y - yMin) / (yMax - yMin)) * innerH;
  const fitPts = lineAt && xMax > xMin
    ? [xMin, xMax].map((x) => `${sx(x)},${sy(lineAt(x))}`).join(' ')
    : '';
  // 实测点按 n_determinants 排序后连成折线，使其呈"曲线"而非孤立散点。
  const ptsInOrder = valid
    .map((p, i) => ({ x: xs[i], y: ys[i], nOrb: p.n_orb }))
    .sort((a, b) => a.x - b.x);
  const curvePts = ptsInOrder.map((d) => `${sx(d.x)},${sy(d.y)}`).join(' ');
  return (
    <svg className="vqe-curve__svg" viewBox={`0 0 ${width} ${height}`} role="img" data-testid="cost-curve">
      <line x1={pad.left} x2={pad.left} y1={pad.top} y2={height - pad.bottom} className="vqe-curve__axis" />
      <line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} className="vqe-curve__axis" />
      {curvePts ? <polyline points={curvePts} fill="none" stroke="var(--accent-cyan)" strokeWidth={1.6} strokeLinejoin="round" /> : null}
      {fitPts ? <polyline points={fitPts} fill="none" stroke="var(--warning)" strokeWidth={2} strokeDasharray="5 4" /> : null}
      {ptsInOrder.map((d, i) => (
        <circle key={i} cx={sx(d.x)} cy={sy(d.y)} r={3.6} fill="var(--accent-cyan)" />
      ))}
      <text x={pad.left - 8} y={pad.top + 4} textAnchor="end" className="vqe-curve__tick">{(10 ** yMax).toFixed(3)}</text>
      <text x={pad.left - 8} y={height - pad.bottom} textAnchor="end" className="vqe-curve__tick">{(10 ** yMin).toFixed(3)}</text>
      <text x={pad.left} y={height - 8} textAnchor="start" className="vqe-curve__tick">n_determinants (log)</text>
      <text x={pad.left + 6} y={pad.top + 10} textAnchor="start" className="vqe-curve__tick">wall_s (log)</text>
    </svg>
  );
}

/** 成本曲线分块：≥3 个活性空间尺寸的实测成本 + 规模–成本幂律指数。 */
export function CostCurveBlock({ curve }: { curve: ChemflowCostCurve }): JSX.Element {
  const t = useTranslate();
  if (!curve.ok) {
    return (
      <div className="trajectory-detail__block">
        <h3 className="trajectory-detail__block-title">{t('trajectory.costTitle')}</h3>
        <div className="trajectory-detail__report-empty">{t('trajectory.costError')}: {curve.error ?? '—'}</div>
      </div>
    );
  }
  const points = curve.points ?? [];
  const fit = curve.fit;
  return (
    <div className="trajectory-detail__block">
      <h3 className="trajectory-detail__block-title">
        {t('trajectory.costTitle')}
        {curve.basis ? <span className="mono" style={{ marginLeft: 8 }}>({curve.basis})</span> : null}
      </h3>
      {curve.compute ? (
        <p className="trajectory-detail__reason" data-testid="cost-compute">
          {t('trajectory.computeNode')}: <span className="mono">{computeText(curve.compute)}</span>
        </p>
      ) : null}
      <div className="energy-table-wrap">
        <table className="energy-table" data-testid="cost-table">
          <thead>
            <tr>
              <th>{t('trajectory.costNorb')}</th>
              <th>{t('trajectory.costQubits')}</th>
              <th>{t('trajectory.costDim')}</th>
              <th>{t('trajectory.costParams')}</th>
              <th>{t('trajectory.costWall')}</th>
              <th>{t('trajectory.costCpu')}</th>
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.n_orb}>
                <td className="mono">{p.n_orb}</td>
                <td className="mono">{p.n_qubits ?? '—'}</td>
                <td className="mono">{p.n_determinants ?? '—'}</td>
                <td className="mono">{p.n_params ?? '—'}</td>
                <td className="mono">{typeof p.wall_s === 'number' ? `${p.wall_s.toFixed(4)} s` : '—'}</td>
                <td className="mono">{typeof p.cpu_s === 'number' ? `${p.cpu_s.toFixed(4)} s` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <CostCurveChart points={points} fit={fit} />
      {fit ? (
        <dl className="trajectory-detail__grid" style={{ marginTop: 8 }}>
          <div><dt>{t('trajectory.costExponent')}</dt><dd className="mono">{fit.exponent.toFixed(3)}</dd></div>
          <div><dt>{t('trajectory.costR2')}</dt><dd className="mono">{fit.r2.toFixed(3)}</dd></div>
          <div><dt>{t('trajectory.costPoints')}</dt><dd className="mono">{fit.n_points}</dd></div>
        </dl>
      ) : null}
      {curve.note ? <p className="trajectory-detail__reason">{curve.note}</p> : null}
      <p className="trajectory-detail__reason">{t('trajectory.costNote')}</p>
    </div>
  );
}

