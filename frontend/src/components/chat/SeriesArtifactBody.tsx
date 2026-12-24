/**
 * SeriesArtifactBody.tsx —— 对话内嵌「计算结果 / 结果曲线」正文（artifact.type='series'）。
 *
 * 契约：payload = { title?, xLabel?, yLabel?, points: [{ x, y, label?, xyz? }] }。
 *  - 多标签指标（如 total energy / HOMO / LUMO / gap）：渲染结构化结果表，
 *    把正文里原本的 Markdown 数值表收进卡片，不重复粘贴文本；
 *  - 连续扫描点：渲染 SVG 折线曲线；
 *  - 原始 JSON 不再展示。
 */
import { useMemo, useState, type JSX } from 'react';
import { useTranslate } from '../../i18n';
import { useUiStore } from '../../store/uiStore';
import { MoleculeArtifactBody } from './MoleculeArtifactBody';
import type { ArtifactContext } from './renderers';
import './SeriesArtifactBody.css';

const HARTREE_TO_EV = 27.211386245988;

interface Point {
  x: number;
  y: number;
  label?: string;
  xyz?: string;
  unit?: string;
}

interface SeriesPayload {
  title?: unknown;
  xLabel?: unknown;
  yLabel?: unknown;
  points?: unknown;
}

interface Series {
  title: string;
  xLabel: string;
  yLabel: string;
  points: Point[];
}

export type SeriesMode = 'metrics' | 'curve';

function parseSeries(raw: unknown): Series | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as SeriesPayload;
  if (!Array.isArray(p.points) || p.points.length === 0) return null;
  const points: Point[] = [];
  for (const item of p.points) {
    if (!item || typeof item !== 'object') return null;
    const row = item as Record<string, unknown>;
    if (typeof row.x !== 'number' || !Number.isFinite(row.x)) return null;
    if (typeof row.y !== 'number' || !Number.isFinite(row.y)) return null;
    points.push({
      x: row.x,
      y: row.y,
      label: typeof row.label === 'string' ? row.label : undefined,
      xyz: typeof row.xyz === 'string' ? row.xyz : undefined,
      unit: typeof row.unit === 'string' ? row.unit : undefined,
    });
  }
  return {
    title: typeof p.title === 'string' ? p.title : '',
    xLabel: typeof p.xLabel === 'string' ? p.xLabel : '',
    yLabel: typeof p.yLabel === 'string' ? p.yLabel : '',
    points,
  };
}

/** 决定渲染模式，供 ArtifactCard 选择徽标文案。 */
export function seriesModeOf(payload: unknown): SeriesMode | null {
  const s = parseSeries(payload);
  if (!s) return null;
  const labels = s.points.map((p) => (p.label ?? '').trim().toLowerCase());
  const distinct = new Set(labels.filter(Boolean));
  return distinct.size === s.points.length && s.points.length >= 2 ? 'metrics' : 'curve';
}

const LABEL_ZH: Record<string, string> = {
  'total energy': '总能量',
  energy: '能量',
  homo: 'HOMO',
  lumo: 'LUMO',
  gap: 'HOMO–LUMO 能隙',
  'homo-lumo gap': 'HOMO–LUMO 能隙',
  'homo-lumo': 'HOMO–LUMO 能隙',
  'relative energy': '相对能量',
};

function labelText(raw: string): string {
  return LABEL_ZH[raw.trim().toLowerCase()] ?? raw.trim();
}

function isEnergyLabel(label: string): boolean {
  return /\b(energy|homo|lumo|gap|hartree|ha)\b/i.test(label);
}

function formatValue(value: number, digits = 6): string {
  const abs = Math.abs(value);
  if (abs !== 0 && (abs < 1e-3 || abs >= 1e6)) return value.toExponential(4);
  return value.toFixed(digits);
}

function axisTick(value: number): string {
  const compact = String(Number(value.toPrecision(5)));
  return compact.length <= 9 ? compact : value.toExponential(1);
}

function plotRange(values: number[]): { min: number; max: number; at: (v: number) => number } {
  let min = values[0];
  let max = values[0];
  for (const v of values) {
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  const mag = Math.max(Math.abs(min), Math.abs(max)) || 1;
  const low = min / mag;
  const span = max / mag - low;
  return { min, max, at: (v) => (span === 0 ? 0.5 : (v / mag - low) / span) };
}

/** 结构化结果表：与「分子轨迹」能量结果一致的区块 + 四列表格。 */
function ResultsTable({ series, t }: { series: Series; t: (key: string, params?: Record<string, string | number>) => string }): JSX.Element {
  const hartree = /^(ha|hartree)$/i.test(series.yLabel.trim()) || series.points.some((p) => isEnergyLabel(p.label ?? ''));
  return (
    <div className="trajectory-detail__block series-card__block">
      <h3 className="trajectory-detail__block-title">{t('series.card.metrics')}</h3>
      <div className="energy-table-wrap">
        <table className="energy-table" data-testid="series-results-table">
          <thead>
            <tr>
              <th>{t('series.card.colName')}</th>
              <th>{t('series.card.colValue')}</th>
              <th>{t('series.card.colConverted')}</th>
              <th>{t('series.card.colUnit')}</th>
            </tr>
          </thead>
          <tbody>
            {series.points.map((p, i) => {
              const label = p.label ?? t('series.card.point', { index: i + 1 });
              const isEv = typeof p.unit === 'string' && /^ev$/i.test(p.unit.trim());
              const showHa = hartree && !isEv;
              const showEv = showHa && isEnergyLabel(label);
              return (
                <tr key={`${label}-${i}`}>
                  <td>{labelText(label)}</td>
                  <td className="mono">{formatValue(p.y)}{showHa ? ' Ha' : isEv ? ' eV' : ''}</td>
                  <td className="mono">{showEv ? `≈ ${formatValue(p.y * HARTREE_TO_EV, 2)} eV` : '—'}</td>
                  <td className="mono">{isEv ? 'eV' : showHa ? 'Ha' : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SeriesCurve({ series, t }: { series: Series; t: (key: string, params?: Record<string, string | number>) => string }): JSX.Element {
  const [selected, setSelected] = useState<number | null>(null);
  const xs = plotRange(series.points.map((p) => p.x));
  const ys = plotRange(series.points.map((p) => p.y));
  const left = 64;
  const right = 16;
  const top = 16;
  const bottom = 38;
  const width = 460;
  const height = 190;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const positions = series.points.map((p) => ({
    x: left + xs.at(p.x) * plotW,
    y: top + (1 - ys.at(p.y)) * plotH,
  }));
  const point = selected === null ? null : series.points[selected];
  return (
    <div className="series-card__curve">
      <svg
        className="series-card__svg"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${series.title || t('artifact.type.series')}，${series.points.length} 个数据点`}
      >
        <path className="series-card__axis" d={`M${left} ${top}V${top + plotH}H${left + plotW}`} />
        <path className="series-card__grid" d={`M${left} ${top + plotH / 2}H${left + plotW}`} />
        <text x={left} y={height - 14}>{axisTick(xs.min)}</text>
        <text x={left + plotW} y={height - 14} textAnchor="end">{axisTick(xs.max)}</text>
        <text x={left - 6} y={top + 4} textAnchor="end">{axisTick(ys.max)}</text>
        <text x={left - 6} y={top + plotH} textAnchor="end">{axisTick(ys.min)}</text>
        <text className="series-card__axis-label" x={left + plotW / 2} y={height - 2} textAnchor="middle">
          {series.xLabel || 'x'}
        </text>
        <text className="series-card__axis-label" x={left} y={10}>{series.yLabel || 'y'}</text>
        <polyline className="series-card__line" points={positions.map((p) => `${p.x},${p.y}`).join(' ')} />
        {positions.map((pos, i) => (
          <g
            key={i}
            className="series-card__point"
            role="button"
            tabIndex={0}
            aria-label={`${series.points[i].label || t('series.card.point', { index: i + 1 })}: ${formatValue(series.points[i].y, 4)}`}
            onClick={() => setSelected(i)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setSelected(i);
              }
            }}
          >
            <circle className="series-card__hit" cx={pos.x} cy={pos.y} r={11} />
            <circle cx={pos.x} cy={pos.y} r={selected === i ? 6 : 4} />
          </g>
        ))}
      </svg>
      {point ? (
        <div className="series-card__selection mono">
          <span>{point.label || t('series.card.point', { index: (selected ?? 0) + 1 })}</span>
          <strong>{formatValue(point.y, 4)} {series.yLabel}</strong>
          <span className="text-faint">x = {formatValue(point.x, 4)}</span>
        </div>
      ) : null}
      {point?.xyz ? (
        <div className="series-card__point-molecule">
          <MoleculeArtifactBody
            payload={{ format: 'xyz', content: point.xyz, label: point.label || series.title }}
            compact
          />
        </div>
      ) : null}
    </div>
  );
}

export function SeriesArtifactBody({
  payload,
  context,
}: {
  payload: unknown;
  context?: ArtifactContext;
}): JSX.Element {
  const t = useTranslate();
  const series = useMemo(() => parseSeries(payload), [payload]);
  if (!series) {
    return <div className="series-card series-card--empty">{t('series.card.noPoints')}</div>;
  }
  const mode = seriesModeOf(payload);
  const openReport = (): void => {
    if (!context?.conversationId || typeof window === 'undefined') return;
    useUiStore.getState().openConversationReport(
      context.conversationId,
      context.artifactId,
      context.messageId,
    );
  };
  return (
    <div className="series-card" data-testid="series-card" data-mode={mode ?? 'curve'}>
      {mode === 'metrics' ? <ResultsTable series={series} t={t} /> : <SeriesCurve series={series} t={t} />}
      {!context?.hideReportButton && context?.conversationId ? (
        <div className="series-card__actions">
          <button
            type="button"
            className="btn btn--sm btn--primary molecule-card__btn"
            data-testid="series-card-report"
            onClick={openReport}
          >
            {t('artifact.viewReport')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
