/**
 * EnergyCurveChart.tsx —— 分子势能面曲线（能量-反应坐标），纯手写 SVG（无图表库）。
 *
 * 职责：把一次 ChemFlow 扫描的 series（distance_angstrom, hf, ccsd_t, fci）
 *       画成折线；HF/CCSD(T)/FCI 各一条，另用一独立标记显示平衡点处
 *       GPU/真机采样得到量测能量（若提供）。
 * Props 契约：
 *   - series：扫描点数组（能量单位 Hartree，距离单位 Å）；
 *   - measuredEnergy / equilibriumDistance：可选，量测能量与其对应距离；
 *   - height：SVG 高度（缺省 260）。
 * 降级行为：有效点 < 1 时渲染空态文本；某条序列全是 null 则不画该线。
 */
import { useTranslate } from '../../i18n';
import type { ChemflowScanPoint } from '../../types/domain';

interface EnergyCurveChartProps {
  series: ChemflowScanPoint[];
  measuredEnergy?: number | null;
  equilibriumDistance?: number | null;
  height?: number;
}

interface SeriesDef {
  key: 'hf' | 'ccsd_t' | 'fci';
  label: string;
  color: string;
}

const SERIES: SeriesDef[] = [
  { key: 'hf', label: 'HF', color: 'var(--info)' },
  { key: 'ccsd_t', label: 'CCSD(T)', color: 'var(--warning)' },
  { key: 'fci', label: 'FCI', color: 'var(--success)' },
];


/** Catmull-Rom → 三次贝塞尔平滑路径，让离散能量点连成连续曲线。 */
function smoothPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x},${points[0].y}`;
  const d: string[] = [`M ${points[0].x},${points[0].y}`];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] ?? p2;
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d.push(`C ${cp1x},${cp1y} ${cp2x},${cp2y} ${p2.x},${p2.y}`);
  }
  return d.join(' ');
}

export function EnergyCurveChart(props: EnergyCurveChartProps): JSX.Element {
  const t = useTranslate();
  const width = 680;
  const height = props.height ?? 260;
  const pad = { left: 56, right: 16, top: 16, bottom: 36 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;

  const valid = props.series.filter((p) => p.hf !== null || p.fci !== null);
  if (valid.length === 0) {
    return <div className="energy-curve__empty">{t('trajectory.noCurve')}</div>;
  }

  const xs = valid.map((p) => p.distance_angstrom);
  const values: number[] = [];
  for (const p of valid) {
    for (const def of SERIES) {
      const v = p[def.key];
      if (typeof v === 'number' && Number.isFinite(v)) values.push(v);
    }
  }
  if (typeof props.measuredEnergy === 'number' && Number.isFinite(props.measuredEnergy)) {
    values.push(props.measuredEnergy);
  }
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const yMin = Math.min(...values);
  const yMax = Math.max(...values);
  const ySpan = yMax - yMin || 1;
  const xSpan = xMax - xMin || 1;

  const sx = (x: number) => pad.left + ((x - xMin) / xSpan) * innerW;
  const sy = (y: number) => pad.top + (1 - (y - yMin) / ySpan) * innerH;

  const yTicks = 4;
  const tickVals = Array.from({ length: yTicks + 1 }, (_, i) => yMin + (ySpan * i) / yTicks);

  return (
    <div className="energy-curve" data-testid="energy-curve">
      <svg
        className="energy-curve__svg"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={t('trajectory.curveAria')}
      >
        {/* y 轴网格 + 刻度 */}
        {tickVals.map((v, i) => (
          <g key={i}>
            <line
              x1={pad.left}
              x2={width - pad.right}
              y1={sy(v)}
              y2={sy(v)}
              className="energy-curve__grid"
            />
            <text x={pad.left - 8} y={sy(v) + 3} textAnchor="end" className="energy-curve__tick">
              {v.toFixed(4)}
            </text>
          </g>
        ))}
        {/* x 轴刻度 */}
        {valid.map((p, i) => (
          <text
            key={`x${i}`}
            x={sx(p.distance_angstrom)}
            y={height - pad.bottom + 16}
            textAnchor="middle"
            className="energy-curve__tick"
          >
            {p.distance_angstrom.toFixed(2)}
          </text>
        ))}
        {/* 轴线 */}
        <line x1={pad.left} x2={pad.left} y1={pad.top} y2={height - pad.bottom} className="energy-curve__axis" />
        <line x1={pad.left} x2={width - pad.right} y1={height - pad.bottom} y2={height - pad.bottom} className="energy-curve__axis" />

        {/* 各序列：平滑曲线 + 实际计算点 */}
        {SERIES.map((def) => {
          const pts = valid
            .filter((p) => typeof p[def.key] === 'number')
            .map((p) => ({ x: sx(p.distance_angstrom), y: sy(p[def.key] as number) }));
          if (pts.length === 0) return null;
          return (
            <g key={def.key}>
              {pts.length >= 2 ? (
                <path
                  d={smoothPath(pts)}
                  fill="none"
                  stroke={def.color}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ) : null}
              {pts.map((pt, i) => (
                <circle key={i} cx={pt.x} cy={pt.y} r={1.8} fill={def.color} />
              ))}
            </g>
          );
        })}

        {/* 量测能量标记（平衡点） */}
        {typeof props.measuredEnergy === 'number' && Number.isFinite(props.measuredEnergy) ? (
          <circle
            cx={sx(props.equilibriumDistance ?? xs[Math.floor(xs.length / 2)])}
            cy={sy(props.measuredEnergy)}
            r={4}
            fill="var(--accent-violet)"
            stroke="var(--bg-base)"
            strokeWidth={1.5}
          />
        ) : null}
      </svg>
      <div className="energy-curve__legend">
        {SERIES.map((def) => (
          <span key={def.key} className="energy-curve__legend-item">
            <span className="energy-curve__swatch" style={{ background: def.color }} />
            {def.label}
          </span>
        ))}
        {typeof props.measuredEnergy === 'number' ? (
          <span className="energy-curve__legend-item">
            <span className="energy-curve__swatch" style={{ background: 'var(--accent-violet)', borderRadius: '50%' }} />
            {t('trajectory.measuredPoint')}
          </span>
        ) : null}
        <span className="energy-curve__legend-note mono">{t('trajectory.axisNote')}</span>
      </div>
    </div>
  );
}
