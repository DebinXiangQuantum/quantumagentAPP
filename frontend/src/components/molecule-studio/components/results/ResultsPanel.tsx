/**
 * 计算结果区：只展示执行返回的 QAP_SERIES、内嵌 PNG 与文本日志。
 * Props 中的 stale 由父层判断；只在用户显式选择时调用 onPoint，绝不自动更换结构。
 * 不校验 xyz 的化学语义，交由父层结构解析器负责；不执行任何日志内容。
 */
import { useEffect, useMemo, useState, useRef, useLayoutEffect, type ReactNode } from 'react';
import './ResultsPanel.css';

export type Point = { x: number; y: number; label?: string; xyz?: string; moleculeIndex?: number };
export type StudioResult = {
  status: 'running' | 'ok' | 'failed' | 'cancelled' | 'timeout';
  stdout: string;
  stderr: string;
  elapsed_s?: number;
  images?: Array<{ name: string; data: string }>;
};
export interface ResultsPanelProps {
  result: StudioResult | null;
  stale: boolean;
  onPoint: (p: Point) => void;
  onFix?: () => void;
  onCollapse?: () => void;
  empty?: ReactNode;
  origin?: string;
}
interface Series {
  title: string;
  xLabel: string;
  yLabel: string;
  points: Point[];
}
type View = 'chart' | 'table' | 'images' | 'logs';

/** 严格校验整组，保留数据顺序及精度；不删点后冒充完整序列。 */
function isSeries(value: unknown): value is Series {
  if (!value || typeof value !== 'object') return false;
  const item = value as Series;
  return (
    typeof item.title === 'string' &&
    typeof item.xLabel === 'string' &&
    typeof item.yLabel === 'string' &&
    Array.isArray(item.points) &&
    item.points.length > 0 &&
    item.points.every(
      (p) =>
        p &&
        typeof p === 'object' &&
        typeof p.x === 'number' &&
        Number.isFinite(p.x) &&
        typeof p.y === 'number' &&
        Number.isFinite(p.y) &&
        (p.label === undefined || typeof p.label === 'string') &&
        (p.xyz === undefined || typeof p.xyz === 'string') &&
        (p.moleculeIndex === undefined || (Number.isSafeInteger(p.moleculeIndex) && p.moleculeIndex >= 0)),
    )
  );
}

/** 仅识别单行前缀；无效行保留在原始日志，并返回可见的拒绝计数。 */
export function parseSeries(stdout: string): { series: Series[]; rejected: number } {
  const series: Series[] = [];
  let rejected = 0;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.startsWith('QAP_SERIES ')) continue;
    try {
      const value: unknown = JSON.parse(line.slice('QAP_SERIES '.length));
      if (isSeries(value)) series.push(value);
      else rejected++;
    } catch {
      rejected++;
    }
  }
  return { series, rejected };
}

/** 限制为裸 base64 且具有 PNG 文件头；浏览器仍负责完整图片解码。 */
function isPng(data: string): boolean {
  return data.startsWith('iVBORw0KGgo') && data.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(data);
}

/** 用归一化坐标避免有限大数相减溢出；常量序列放在轴的中间。 */
function scale(values: number[]): { min: number; max: number; at: (n: number) => number } {
  let min = values[0];
  let max = values[0];
  for (const n of values) {
    min = Math.min(min, n);
    max = Math.max(max, n);
  }
  const magnitude = Math.max(Math.abs(min), Math.abs(max)) || 1;
  const low = min / magnitude;
  const span = max / magnitude - low;
  return { min, max, at: (n) => (span === 0 ? 0.5 : (n / magnitude - low) / span) };
}

// 这些是 SVG 内部坐标，不是界面像素或设计 token；图形随容器等比缩放。
const AXES = { left: 86, top: 22, right: 24, bottom: 54, dot: 5, hit: 11 };

/** 轴标签缩写；数值表、悬停和下载都使用原始精度。 */
function tick(value: number): string {
  const compact = String(Number(value.toPrecision(6)));
  return compact.length <= 9 ? compact : value.toExponential(2).replace('e+', 'e');
}
/** 无插值的折线连接输入顺序；每个点支持键盘选择，数值表为等价入口。 */
function SeriesChart({
  series,
  selected,
  onSelect,
}: {
  series: Series;
  selected: number | null;
  onSelect: (index: number) => void;
}) {
  // 用实际可见尺寸排布坐标轴，拖动分隔条时保持文字与点击区域大小。
  const element = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ width: 560, height: 230 });
  useLayoutEffect(() => {
    if (!element.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(
      ([
        {
          contentRect: { width, height },
        },
      ]) => {
        if (width && height) setSize({ width: Math.max(310, width), height: Math.max(140, height) });
      },
    );
    observer.observe(element.current);
    return () => observer.disconnect();
  }, []);
  const PLOT = { ...AXES, ...size };
  const xs = scale(series.points.map((p) => p.x));
  const ys = scale(series.points.map((p) => p.y));
  const width = PLOT.width - PLOT.left - PLOT.right;
  const height = PLOT.height - PLOT.top - PLOT.bottom;
  const positions = series.points.map((p) => ({
    x: PLOT.left + xs.at(p.x) * width,
    y: PLOT.top + (1 - ys.at(p.y)) * height,
  }));
  return (
    <svg
      ref={element}
      className="results-chart"
      viewBox={`0 0 ${PLOT.width} ${PLOT.height}`}
      role="group"
      aria-label={`${series.title}，${series.points.length} 个数据点`}
    >
      <path className="results-axis" d={`M${PLOT.left} ${PLOT.top}V${PLOT.top + height}H${PLOT.left + width}`} />
      <path
        className="results-grid"
        d={`M${PLOT.left} ${PLOT.top}H${PLOT.left + width}M${PLOT.left} ${PLOT.top + height / 2}H${PLOT.left + width}`}
      />
      <text x={PLOT.left} y={PLOT.height - 32}>
        {tick(xs.min)}
      </text>
      <text x={PLOT.left + width} y={PLOT.height - 32} textAnchor="end">
        {tick(xs.max)}
      </text>
      <text x={PLOT.left - 8} y={PLOT.top + 4} textAnchor="end">
        {tick(ys.max)}
      </text>
      <text x={PLOT.left - 8} y={PLOT.top + height} textAnchor="end">
        {tick(ys.min)}
      </text>
      <text className="results-axis-label" x={PLOT.left} y={12}>
        {series.yLabel}
      </text>
      <text className="results-axis-label" x={PLOT.left + width / 2} y={PLOT.height - 6} textAnchor="middle">
        {series.xLabel}
      </text>
      <polyline className="results-line" points={positions.map((p) => `${p.x},${p.y}`).join(' ')} />
      {positions.map((position, index) => (
        <g
          key={index}
          className="results-point"
          role="button"
          tabIndex={0}
          aria-label={`选择数据点 ${index + 1}：${series.points[index].label || `点 ${index + 1}`}`}
          aria-pressed={selected === index}
          onClick={() => onSelect(index)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onSelect(index);
            }
          }}
        >
          <title>{`${series.points[index].label || `点 ${index + 1}`}：${series.points[index].x}, ${series.points[index].y}`}</title>
          <circle className="results-point-hit" cx={position.x} cy={position.y} r={PLOT.hit} />
          <circle cx={position.x} cy={position.y} r={PLOT.dot} />
        </g>
      ))}
    </svg>
  );
}

const STATUS: Record<StudioResult['status'], string> = {
  running: '正在计算',
  ok: '计算完成',
  failed: '计算失败',
  cancelled: '计算已取消',
  timeout: '计算超时',
};

/** 独立、受控的数据入口；内部仅保留视图与用户选择状态。 */
export function ResultsPanel({ result, stale, onPoint, onFix, onCollapse, empty, origin }: ResultsPanelProps) {
  const parsed = useMemo(() => parseSeries(result?.stdout ?? ''), [result?.stdout]);
  const images = useMemo(() => (result?.images ?? []).filter((image) => isPng(image.data)), [result?.images]);
  const [view, setView] = useState<View>(() =>
    parsed.series.length ? 'chart' : images.length ? 'images' : result ? 'logs' : 'chart',
  );
  const [group, setGroup] = useState(0);
  const [selection, setSelection] = useState<{ stdout: string; group: number; index: number } | null>(null);
  const activeGroup = Math.min(group, Math.max(0, parsed.series.length - 1));
  const series = parsed.series[activeGroup];
  const selected = selection?.stdout === result?.stdout && selection?.group === activeGroup ? selection.index : null;
  const point = selected === null ? undefined : series?.points[selected];
  const failed = result && ['failed', 'timeout'].includes(result.status);
  const running = result?.status === 'running';
  const [waited, setWaited] = useState(0);
  useEffect(() => {
    if (!running) return;
    setWaited(0);
    const timer = window.setInterval(() => setWaited((v) => v + 1), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  /** 每次显式点击只通知一次；无 xyz 的点仍可查看数值，由父层决定是否更新结构。 */
  function choose(index: number): void {
    if (!series || !result) return;
    setSelection({ stdout: result.stdout, group: activeGroup, index });
    onPoint(series.points[index]);
  }
  return (
    <section className="results-panel" aria-label="计算结果">
      <header className="results-header">
        <div className="results-heading">
          <strong>计算结果</strong>
          <span className={`results-status results-status-${result?.status ?? 'idle'}`} role="status">
            {result ? STATUS[result.status] : '等待运行'}
          </span>
        </div>
        <div className="results-actions">
          {origin && <span>{origin}</span>}
          {result?.elapsed_s !== undefined && Number.isFinite(result.elapsed_s) && result.elapsed_s >= 0 && (
            <span className="results-mono">{result.elapsed_s.toFixed(2)} s</span>
          )}
          {onCollapse && (
            <button type="button" onClick={onCollapse} aria-label="收起计算结果">
              收起 ▾
            </button>
          )}
        </div>
      </header>
      {stale && <p className="results-notice">输入已更改，以下结果可能已过期，请重新运行计算。</p>}
      {failed && (
        <div className="results-error" role="alert">
          <span>{STATUS[result.status]}。请查看错误日志后重试。</span>
          {onFix && (
            <button type="button" onClick={onFix}>
              检查并修复
            </button>
          )}
        </div>
      )}
      {result?.status === 'cancelled' && <p className="results-notice">任务已取消，已返回的数据可能不完整。</p>}
      {running && (
        <p className="results-muted">
          计算中，已等待 {waited} 秒。大分子 RHF 单点需串行计算多个构象，通常约 30–90 秒；
          全部数据点算完后会一次性显示图表与日志，期间可点「停止运行」中断。
        </p>
      )}
      {!result ? (
        (empty ?? <div className="results-empty">运行计算后，结果将显示在这里。</div>)
      ) : (
        <>
          <div className="results-toolbar" role="group" aria-label="结果视图">
            {(
              [
                ['chart', '图表'],
                ['table', '表格'],
                ['images', `图片（${images.length}）`],
                ['logs', '原始日志'],
              ] as Array<[View, string]>
            ).map(([id, label]) => (
              <button type="button" key={id} aria-pressed={view === id} onClick={() => setView(id)}>
                {label}
              </button>
            ))}
          </div>
          {parsed.rejected > 0 && (
            <p className="results-notice">{parsed.rejected} 组数据格式无效，未绘制。可在原始日志中检查。</p>
          )}
          {(view === 'chart' || view === 'table') && (
            <>
              {series ? (
                <>
                  <div className="results-series-heading">
                    {parsed.series.length > 1 ? (
                      <label>
                        数据组{' '}
                        <select
                          aria-label="选择数据组"
                          value={activeGroup}
                          onChange={(e) => {
                            setGroup(Number(e.target.value));
                            setSelection(null);
                          }}
                        >
                          {parsed.series.map((s, index) => (
                            <option value={index} key={index}>
                              {s.title || `数据组 ${index + 1}`}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <strong>{series.title || '数值序列'}</strong>
                    )}
                    <span>{series.points.length} 个数据点</span>
                  </div>
                  {view === 'chart' ? (
                    <SeriesChart series={series} selected={selected} onSelect={choose} />
                  ) : (
                    <div className="results-table-wrap">
                      <table>
                        <caption>{series.title || '数值序列'}</caption>
                        <thead>
                          <tr>
                            <th scope="col">数据点</th>
                            <th scope="col">{series.xLabel || 'x'}</th>
                            <th scope="col">{series.yLabel || 'y'}</th>
                            <th scope="col">结构</th>
                          </tr>
                        </thead>
                        <tbody>
                          {series.points.map((p, index) => (
                            <tr key={index} data-selected={selected === index}>
                              <th scope="row">
                                <button
                                  type="button"
                                  aria-label={`选择第 ${index + 1} 行`}
                                  aria-pressed={selected === index}
                                  onClick={() => choose(index)}
                                >
                                  {p.label || `点 ${index + 1}`}
                                </button>
                              </th>
                              <td>{String(p.x)}</td>
                              <td>{String(p.y)}</td>
                              <td>{p.xyz ? '可联动' : '未返回'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <div className="results-selection" aria-live="polite">
                    {point ? (
                      <>
                        <strong>已选择：{point.label || `点 ${selected! + 1}`}</strong>
                        <span className="results-mono">
                          x = {String(point.x)}　 y = {String(point.y)}
                        </span>
                        <span>{point.xyz ? '已请求查看对应结构' : '此点未返回结构坐标'}</span>
                      </>
                    ) : (
                      <span>选择数据点查看坐标；含结构数据时可联动预览。</span>
                    )}
                  </div>
                </>
              ) : (
                <div className="results-empty">
                  {running ? '计算中，全部数据点完成后会一次性生成图表。' : '本次执行未返回可绘制的数值序列。'}
                  {!running && (
                    <button type="button" onClick={() => setView('logs')}>
                      查看原始日志
                    </button>
                  )}
                </div>
              )}
            </>
          )}
          {view === 'images' && (
            <div className="results-images">
              {images.length ? (
                images.map((image, index) => (
                  <figure key={index}>
                    <img
                      src={`data:image/png;base64,${image.data}`}
                      alt={image.name || `计算图片 ${index + 1}`}
                      loading="lazy"
                    />
                    <figcaption>{image.name || `计算图片 ${index + 1}`}</figcaption>
                  </figure>
                ))
              ) : (
                <p className="results-empty">尚未返回 PNG 图片。</p>
              )}
              {images.length < (result.images?.length ?? 0) && (
                <p className="results-notice">部分图片格式无效，未显示。</p>
              )}
            </div>
          )}
          {view === 'logs' && (
            <div className="results-logs">
              <h4>标准输出</h4>
              <pre tabIndex={0} aria-label="标准输出">
                {result.stdout || '（无输出）'}
              </pre>
              <h4>错误输出</h4>
              <pre className={result.stderr ? 'results-stderr' : ''} tabIndex={0} aria-label="错误输出">
                {result.stderr || '（无错误输出）'}
              </pre>
            </div>
          )}
        </>
      )}
    </section>
  );
}
