/**
 * CreditsUsageChart.tsx —— 积分消耗折线图（v1.26）。
 *
 * 职责：把账本里的消费记录按时间升序累计，用纯 SVG 折线 + 面积展示
 * 「积分消耗」随时间的增长趋势；无消费记录时展示空态提示。
 * Props 契约：ledger（积分账本条目，可含充值；这里只统计 amount < 0 的消费）。
 */
import type { CreditEntry } from '../../types/domain';
import { useTranslate } from '../../i18n';

const W = 720;
const H = 200;
const PAD = { top: 16, right: 16, bottom: 28, left: 52 };

function fmt(n: number): string {
  return (Math.round(n * 1000) / 1000).toLocaleString('zh-CN');
}

function fmtDate(ts: string): string {
  return ts.replace('T', ' ').slice(5, 16);
}

export function CreditsUsageChart({ ledger }: { ledger: CreditEntry[] }): JSX.Element {
  const t = useTranslate();
  const charges = ledger
    .filter((e) => e.amount < 0)
    .slice()
    .sort((a, b) => a.ts.localeCompare(b.ts));

  if (charges.length === 0) {
    return (
      <section className="credits-chart" data-testid="credits-usage-chart">
        <header className="credits-chart__header">
          <h4 className="credits-chart__title">{t('credits.chart.title')}</h4>
        </header>
        <p className="settings-hint">{t('credits.chart.empty')}</p>
      </section>
    );
  }

  let acc = 0;
  const points = charges.map((entry) => {
    acc += Math.abs(entry.amount);
    return { y: acc, ts: entry.ts };
  });
  const total = acc;
  const yMax = total > 0 ? total * 1.1 : 1;
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const xAt = (i: number): number =>
    PAD.left + (points.length === 1 ? innerW / 2 : (i / (points.length - 1)) * innerW);
  const yAt = (v: number): number => PAD.top + innerH - (v / yMax) * innerH;

  const linePath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(p.y).toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L${xAt(points.length - 1).toFixed(1)},${PAD.top + innerH} L${xAt(0).toFixed(1)},${PAD.top + innerH} Z`;

  const yTicks = [0, total / 2, total];
  const first = points[0];
  const last = points[points.length - 1];

  return (
    <section className="credits-chart" data-testid="credits-usage-chart">
      <header className="credits-chart__header">
        <h4 className="credits-chart__title">{t('credits.chart.title')}</h4>
        <div className="credits-chart__stats">
          <span className="credits-chart__stat">
            {t('credits.chart.count')}: <b className="mono">{charges.length}</b>
          </span>
          <span className="credits-chart__stat">
            {t('credits.chart.total')}: <b className="mono credits-neg">{fmt(total)}</b>
          </span>
        </div>
      </header>
      <svg
        className="credits-chart__svg"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={t('credits.chart.title')}
      >
        {yTicks.map((v) => {
          const y = yAt(v);
          return (
            <g key={v}>
              <line
                x1={PAD.left}
                x2={W - PAD.right}
                y1={y}
                y2={y}
                className="credits-chart__grid"
              />
              <text x={PAD.left - 8} y={y + 4} textAnchor="end" className="credits-chart__tick">
                {fmt(v)}
              </text>
            </g>
          );
        })}
        <path d={areaPath} className="credits-chart__area" />
        <path d={linePath} className="credits-chart__line" />
        {points.map((p, i) => (
          <circle key={i} cx={xAt(i)} cy={yAt(p.y)} r={2.6} className="credits-chart__dot" />
        ))}
        <text
          x={xAt(0)}
          y={H - 6}
          textAnchor={points.length === 1 ? 'middle' : 'start'}
          className="credits-chart__tick"
        >
          {fmtDate(first.ts)}
        </text>
        {points.length > 1 ? (
          <text x={xAt(points.length - 1)} y={H - 6} textAnchor="end" className="credits-chart__tick">
            {fmtDate(last.ts)}
          </text>
        ) : null}
      </svg>
    </section>
  );
}
