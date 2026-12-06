import { useEffect, useId, useState } from 'react';
import { formatSigned } from '../../chem/bondPerception';
import { isMultiplicityConsistent } from '../../chem/model';
import { t } from '../../i18n';

interface IntInputProps {
  id: string;
  value: number;
  min?: number;
  disabled?: boolean;
  invalidMessage: string;
  onCommit: (v: number) => void;
}

/** 整数输入框：输入过程中允许暂时不合法（如只输入了“-”），合法时才提交。 */
function IntInput({ id, value, min, disabled, invalidMessage, onCommit }: IntInputProps) {
  const [text, setText] = useState(String(value));
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    setText(String(value));
    setInvalid(false);
  }, [value]);

  const handle = (raw: string) => {
    setText(raw);
    const ok = /^[-+]?\d+$/.test(raw.trim()) && (min === undefined || Number(raw) >= min);
    setInvalid(!ok && raw.trim() !== '' && raw.trim() !== '-');
    if (ok) onCommit(Number(raw));
  };

  return (
    <>
      <input
        id={id}
        className="input input-number"
        type="number"
        step={1}
        min={min}
        inputMode="numeric"
        value={text}
        disabled={disabled}
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-err` : undefined}
        onChange={(e) => handle(e.target.value)}
        onBlur={() => {
          if (invalid || text.trim() === '' || text.trim() === '-') {
            setText(String(value));
            setInvalid(false);
          }
        }}
      />
      {invalid && (
        <span id={`${id}-err`} className="hint danger">
          {invalidMessage}
        </span>
      )}
    </>
  );
}

interface Props {
  charge: number;
  multiplicity: number;
  onChargeChange: (v: number) => void;
  onMultiplicityChange: (v: number) => void;
  /** 当前电荷下的电子数；没有分子时为 null */
  electrons: number | null;
  /** 画板上各原子形式电荷之和（仅标签 1 提示用） */
  formalChargeSum?: number;
  disabled?: boolean;
}

/** 总电荷 / 自旋多重度：两个整数输入框，附带电子数与一致性提示。 */
export function ChargeSpinFields({
  charge,
  multiplicity,
  onChargeChange,
  onMultiplicityChange,
  electrons,
  formalChargeSum,
  disabled,
}: Props) {
  const base = useId();
  const parityOk = electrons === null || isMultiplicityConsistent(electrons, multiplicity);
  return (
    <div className="field-row">
      <div className="field">
        <label className="field-label" htmlFor={`${base}-charge`}>
          {t('charge.total')}
        </label>
        <IntInput
          id={`${base}-charge`}
          value={charge}
          disabled={disabled}
          invalidMessage={t('charge.invalid')}
          onCommit={onChargeChange}
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor={`${base}-mult`}>
          {t('charge.multiplicity')}
        </label>
        <IntInput
          id={`${base}-mult`}
          value={multiplicity}
          min={1}
          disabled={disabled}
          invalidMessage={t('charge.multiplicityMin')}
          onCommit={onMultiplicityChange}
        />
      </div>
      <div className="field">
        {electrons !== null && (
          <span className="hint mono">{t('charge.electronsHint', { n: electrons })}</span>
        )}
        {!parityOk && electrons !== null && (
          <span className="hint warning" role="status">
            {t('charge.parityMismatch', {
              n: electrons,
              parity: electrons % 2 === 0 ? t('charge.even') : t('charge.odd'),
              m: multiplicity,
            })}
          </span>
        )}
        {formalChargeSum !== undefined && formalChargeSum !== charge && (
          <span className="hint warning" role="status">
            {t('charge.formalMismatch', { sum: formatSigned(formalChargeSum), total: formatSigned(charge) })}
          </span>
        )}
      </div>
    </div>
  );
}
