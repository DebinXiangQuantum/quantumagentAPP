import { useId } from 'react';
import { t } from '../../i18n';
import type { QclParameter } from '../../qcl/parser';

const round = (v: number, digits = 4) => Number(v.toFixed(digits));

export function formatParamValue(v: number | undefined): string {
  return v === undefined || !Number.isFinite(v) ? '—' : String(round(v));
}

/** 连续滑块的范围：默认值的 0.5–3 倍（正数）；可在输入框里填写范围以外的值。 */
function rangeFor(v: number): [number, number] {
  if (v > 0) return [round(v * 0.5, 3), round(v * 3, 3)];
  if (v < 0) return [round(v * 3, 3), round(v * 0.5, 3)];
  return [-2, 2];
}

interface Props {
  param: QclParameter;
  value: number | undefined;
  onChange: (v: number) => void;
}

/** 单个 QCL 参数：序列参数用离散滑块，标量参数用连续滑块 + 数字输入。 */
export function ParamControl({ param, value, onChange }: Props) {
  const id = useId();
  const values = param.values && param.values.length > 1 ? param.values : null;

  if (values) {
    const index = Math.max(0, values.findIndex((x) => x === value));
    return (
      <div className="param">
        <div className="param-head">
          <label className="mono" htmlFor={id}>
            {param.name}
          </label>
          <span className="mono param-value">{formatParamValue(values[index])}</span>
        </div>
        <input
          id={id}
          className="range"
          type="range"
          min={0}
          max={values.length - 1}
          step={1}
          value={index}
          aria-valuetext={`${param.name} = ${formatParamValue(values[index])}`}
          onChange={(e) => onChange(values[Number(e.target.value)])}
        />
        <span className="hint">{t('qcl.paramFromLoop', { i: index + 1, n: values.length })}</span>
      </div>
    );
  }

  const def = param.defaultValue;
  const [lo, hi] = def !== null ? rangeFor(def) : [0, 0];
  const sourceHint =
    param.source === 'compile'
      ? t('qcl.paramFromCompile', { v: formatParamValue(def ?? undefined) })
      : param.source === 'default'
        ? t('qcl.paramFromDefault', { v: formatParamValue(def ?? undefined) })
        : param.source === 'loop' && def !== null
          ? t('qcl.paramFromLoopSingle', { v: formatParamValue(def) })
          : t('qcl.paramUnknown');
  return (
    <div className="param">
      <div className="param-head">
        <label className="mono" htmlFor={id}>
          {param.name}
        </label>
        <input
          className="input input-number"
          type="number"
          step="any"
          aria-label={t('qcl.paramInput', { name: param.name })}
          value={value ?? ''}
          placeholder={t('qcl.paramPlaceholder')}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (e.target.value.trim() !== '' && Number.isFinite(v)) onChange(v);
          }}
        />
      </div>
      {def !== null && (
        <input
          id={id}
          className="range"
          type="range"
          min={lo}
          max={hi}
          step={round((hi - lo) / 500, 4) || 0.001}
          value={value ?? def}
          aria-valuetext={`${param.name} = ${formatParamValue(value)}`}
          onChange={(e) => onChange(Number(e.target.value))}
        />
      )}
      <span className="hint">{sourceHint}</span>
    </div>
  );
}
