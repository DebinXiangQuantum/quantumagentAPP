/**
 * ResultArtifactBody.tsx —— 对话内嵌「计算结果卡片」正文（artifact.type='result'）。
 *
 * 职责：展示一次分子计算（ChemFlow / QCL）的真实结果——能量、收敛、
 * 量子比特/线路门数等指标 + 备注 + 输出摘要。
 * 契约：payload = { label, kind, status, energy_hartree, metrics[], notes[], lines[], run_id }
 */
import type { JSX } from 'react';
import { useTranslate } from '../../i18n';
import { useUiStore } from '../../store/uiStore';
import type { ArtifactContext } from './renderers';

interface ResultPayload {
  label?: unknown;
  kind?: unknown;
  status?: unknown;
  energy_hartree?: unknown;
  metrics?: unknown;
  notes?: unknown;
  lines?: unknown;
  run_id?: unknown;
}

interface MetricRow {
  label: string;
  value: string;
  unit: string;
}

function readMetrics(raw: unknown): MetricRow[] {
  if (!Array.isArray(raw)) return [];
  const out: MetricRow[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (typeof row.label !== 'string' || row.label.length === 0) continue;
    const value = row.value;
    if (value === null || value === undefined || value === '') continue;
    out.push({
      label: row.label,
      value: typeof value === 'number' ? String(value) : String(value),
      unit: typeof row.unit === 'string' ? row.unit : '',
    });
  }
  return out;
}

function readStrings(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is string => typeof x === 'string' && x.length > 0);
}

export function ResultArtifactBody({
  payload,
  context,
}: {
  payload: unknown;
  context?: ArtifactContext;
}): JSX.Element {
  const t = useTranslate();
  const p = (payload && typeof payload === 'object' ? payload : {}) as ResultPayload;
  const energy =
    typeof p.energy_hartree === 'number' && Number.isFinite(p.energy_hartree)
      ? p.energy_hartree
      : null;
  const metrics = readMetrics(p.metrics);
  const notes = readStrings(p.notes);
  const lines = readStrings(p.lines);
  const status = typeof p.status === 'string' ? p.status : '';

  const openReport = (): void => {
    if (!context?.conversationId || typeof window === 'undefined') return;
    useUiStore.getState().openConversationReport(
      context.conversationId,
      context.artifactId,
      context.messageId,
    );
  };
  return (
    <div className="result-card" data-testid="result-card" data-status={status || undefined}>
      {energy !== null ? (
        <div className="result-card__energy" data-testid="result-card-energy">
          {t('result.card.energy', { value: energy.toFixed(6) })}
        </div>
      ) : null}
      {metrics.length > 0 ? (
        <dl className="result-card__metrics">
          {metrics.map((m, i) => (
            <div className="result-card__metric" key={`${m.label}-${i}`}>
              <dt>{m.label}</dt>
              <dd className="mono">
                {m.value}
                {m.unit ? ` ${m.unit}` : ''}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {notes.length > 0 ? (
        <ul className="result-card__notes">
          {notes.map((note, i) => (
            <li key={i}>{note}</li>
          ))}
        </ul>
      ) : null}
      {lines.length > 0 ? (
        <pre className="result-card__lines mono" data-testid="result-card-lines">
          {lines.join('\n')}
        </pre>
      ) : null}
      {!context?.hideReportButton && context?.conversationId ? (
        <div className="series-card__actions">
          <button
            type="button"
            className="btn btn--sm btn--primary molecule-card__btn"
            data-testid="result-card-report"
            onClick={openReport}
          >
            {t('artifact.viewReport')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
