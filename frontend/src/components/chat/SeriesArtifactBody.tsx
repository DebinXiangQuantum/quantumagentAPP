/**
 * SeriesArtifactBody.tsx —— 对话内嵌「结果曲线 / 指标结果」正文（artifact.type='series'）。
 *
 * 契约：payload = { title?, xLabel?, yLabel?, points: [{ x, y, label?, xyz? }] }。
 *  - 多标签、不同物理量的点（如 total energy / HOMO / LUMO / gap）：渲染指标卡；
 *  - 连续扫描点（如键长-能量）：渲染 SVG 折线曲线 + 数值表；
 *  - 原始 JSON 只放在折叠区，默认不展示，避免「只有数据没渲染」的观感。
 */
import { useMemo, useState, type JSX } from 'react';
import { useTranslate } from '../../i18n';
import { MoleculeArtifactBody } from './MoleculeArtifactBody';
import './SeriesArtifactBody.css';

const HARTREE_TO_EV = 27.211386245988;

interface Point {
  x: number;
  y: number;
  label?: string;
  xyz?: string;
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

const LABEL_ZH: Record<string, string> = {
  'total energy': '总能量',
  energy: '能量',
  homo: 'HOMO',
  lumo: 'LUMO',
  gap: '能隙',
  'homo-lumo gap': 'HOMO–LUMO 能隙',
  'homo-lumo': 'HOMO–LUMO 能隙',
  'relative energy': '相对能量',
};

function labelText(raw: string): string {
  const key = raw.trim().toLowerCase();
  return LABEL_ZH[key] ?? raw.trim();
}

function isEnergyLabel(label: string): boolean {
  return /\b(energy|homo|lumo|gap|hartree|ha)\b/i.test(label);
}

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
    });
  }
  return {
    title: typeof p.title === 'string' ? p.title : '',
    xLabel: typeof p.xLabel === 'string' ? p.xLabel : '',
    yLabel: typeof p.yLabel === 'string' ? p.yLabel : '',
    points,
  };
}

/** 标签各不相同且多为能量/轨道指标时走指标卡，否则走扫描曲线。 */
function isMetricSeries(s: Series): boolean {
  const labels = s.points.map((p) => (p.label ?? '').trim());
  if (!labels.every(Boolean)) return false;
  const distinct = new Set(labels.map((l) => l.toLowerCase()));
  if (distinct.size !== s.points.length || s.points.length < 2) return false;
  const sequential = s.points.every((p, i) => p.x === i + 1);
  const energyLike = labels.some(isEnergyLabel);
  return sequential || (energyLike && /^(ha|hartree|ev)$/i.test(s.yLabel.trim()));
}

function formatValue(value: number): string {
  const abs = Math.abs(value);
  if (abs !== 0 && (abs < 1e-3 || abs >= 1e6)) return value.toExponential(4);
  return value.toFixed(6);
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
        aria-label={`${series.title || t('series.card.curve')}，${series.points.length} 个数据点`}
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
        <polyline
          className="series-card__line"
          points={positions.map((p) => `${p.x},${p.y}`).join(' ')}
        />
        {positions.map((pos, i) => (
          <g
            key={i}
            className="series-card__point"
            role="button"
            tabIndex={0}
            aria-label={`${series.points[i].label || t('series.card.point', { index: i + 1 })}: ${formatValue(series.points[i].y)}`}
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
          <strong>{formatValue(point.y)} {series.yLabel}</strong>
          <span className="text-faint">x = {formatValue(point.x)}</span>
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

export function SeriesArtifactBody({ payload }: { payload: unknown }): JSX.Element {
  const t = useTranslate();
  const series = useMemo(() => parseSeries(payload), [payload]);
  if (!series) {
    return <div className="series-card series-card--empty">{t('series.card.noPoints')}</div>;
  }
  const metric = isMetricSeries(series);
  const hartree = /^(ha|hartree)$/i.test(series.yLabel.trim()) || series.points.some((p) => isEnergyLabel(p.label ?? ''));
  return (
    <div className="series-card" data-testid="series-card" data-mode={metric ? 'metrics' : 'curve'}>
      <div className="series-card__heading">
        <span className="series-card__title">{series.title || t('series.card.metrics')}</span>
        <span className="series-card__sub text-faint">
          {metric ? t('series.card.metrics') : t('series.card.curve')} · {series.points.length}
        </span>
      </div>
      {metric ? (
        <div className="series-card__metrics">
          {series.points.map((p, i) => {
            const label = p.label ?? t('series.card.point', { index: i + 1 });
            const ev = hartree && isEnergyLabel(label) ? p.y * HARTREE_TO_EV : null;
            return (
              <div className="series-card__metric" key={`${label}-${i}`} data-testid="series-metric">
                <div className="series-card__metric-label">{labelText(label)}</div>
                <div className="series-card__metric-value mono">
                  {formatValue(p.y)}
                  {hartree ? <span className="series-card__unit"> Ha</span> : null}
                </div>
                {ev !== null ? (
                  <div className="series-card__metric-sub mono">
                    {t('series.card.ev', { value: ev.toFixed(3) })}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : (
        <SeriesCurve series={series} t={t} />
      )}
      <details className="series-card__raw">
        <summary>{t('series.card.rawToggle')}</summary>
        <pre className="artifact-json mono">{JSON.stringify(payload, null, 2)}</pre>
      </details>
    </div>
  );
}
