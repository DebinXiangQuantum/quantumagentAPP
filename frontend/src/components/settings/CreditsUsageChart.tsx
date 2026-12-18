/**
 * CreditsUsageChart.tsx —— 积分消耗折线 / 柱状图（v1.26，v1.75 支持面积/柱状切换）。
 *
 * 职责：把账本里的消费记录按时间升序统计，用纯 SVG 展示「积分消耗」随时间的变化；
 *  - mode='area'（默认）：累计消费折线 + 面积；
 *  - mode='bar'：逐笔消费的柱状图；
 *  - embedded=true：只渲染 SVG（放进 CreditsDashboard 的分析面板里，不重复标题）。
 * Props 契约：{ ledger, mode?, embedded? }。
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

export function CreditsUsageChart({
  ledger,
  mode = 'area',
  embedded = false,
}: {
  ledger: CreditEntry[];
  mode?: 'area' | 'bar';
  embedded?: boolean;
}): JSX.Element | null {
  const t = useTranslate();
  const charges = ledger
    .filter((e) => e.amount < 0)
    .slice()
    .sort((a, b) => a.ts.localeCompare(b.ts));

  if (charges.length === 0) {
    return embedded ? null : (
      <section className="credits-chart" data-testid="credits-usage-chart">
        <header className="credits-chart__header">
          <h4 className="credits-chart__title">{t('credits.chart.title')}</h4>
        </header>
        <p className="settings-hint">{t('credits.chart.empty')}</p>
      </section>
    );
  }

  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const amounts = charges.map((e) => Math.abs(e.amount));
  const total = amounts.reduce((a, b) => a + b, 0);

  // 面积/折线模式：按时间累计
  let acc = 0;
  const points = charges.map((entry) => {
    acc += Math.abs(entry.amount);
    return { y: acc, ts: entry.ts };
  });
  const yMax = mode === 'bar' ? Math.max(...amounts, 1) * 1.1 : (total > 0 ? total * 1.1 : 1);
  const yAt = (v: number): number => PAD.top + innerH - (v / yMax) * innerH;

  const xAt = (i: number): number =>
    PAD.left + (points.length === 1 ? innerW / 2 : (i / (points.length - 1)) * innerW);
  const linePath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(p.y).toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L${xAt(points.length - 1).toFixed(1)},${PAD.top + innerH} L${xAt(0).toFixed(1)},${PAD.top + innerH} Z`;

  const yTicks = mode === 'bar'
    ? [0, yMax / 2.2, yMax / 1.1]
    : [0, total / 2, total];
  const first = points[0];
  const last = points[points.length - 1];

  const svg = (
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
            <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} className="credits-chart__grid" />
            <text x={PAD.left - 8} y={y + 4} textAnchor="end" className="credits-chart__tick">
              {fmt(v)}
            </text>
          </g>
        );
      })}
      {mode === 'bar' ? (
        <g>
          {amounts.map((amount, i) => {
            const bandW = innerW / amounts.length;
            const barW = Math.max(bandW * 0.56, 3);
            const x = PAD.left + bandW * i + (bandW - barW) / 2;
            const y = yAt(amount);
            return (
              <rect
                key={i}
                x={x}
                y={y}
                width={barW}
                height={Math.max(PAD.top + innerH - y, 0)}
                rx={2}
                className="credits-chart__bar"
              >
                <title>{fmt(amount)}</title>
              </rect>
            );
          })}
        </g>
      ) : (
        <>
          <path d={areaPath} className="credits-chart__area" />
          <path d={linePath} className="credits-chart__line" />
          {points.map((p, i) => (
            <circle key={i} cx={xAt(i)} cy={yAt(p.y)} r={2.6} className="credits-chart__dot" />
          ))}
        </>
      )}
      <text
        x={mode === 'bar' ? PAD.left : xAt(0)}
        y={H - 6}
        textAnchor={mode === 'bar' || points.length > 1 ? 'start' : 'middle'}
        className="credits-chart__tick"
      >
        {fmtDate(first.ts)}
      </text>
      {points.length > 1 ? (
        <text x={W - PAD.right} y={H - 6} textAnchor="end" className="credits-chart__tick">
          {fmtDate(last.ts)}
        </text>
      ) : null}
    </svg>
  );

  if (embedded) return svg;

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
      {svg}
    </section>
  );
}
