/** 可键盘操作的面板分隔线。双击恢复默认值，窄屏改为自然排列。 */
import type { PointerEvent, KeyboardEvent } from 'react';
interface Props {
  label: string;
  vertical?: boolean;
  initial: number;
  value: number;
  onChange: (value: number) => void;
}

export function Splitter({ label, vertical, initial, value, onChange }: Props) {
  const limit = (n: number) => onChange(Math.max(28, Math.min(72, Math.round(n))));
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    const bar = e.currentTarget;
    if (!bar.hasPointerCapture(e.pointerId)) return;
    const area = bar.parentElement!.getBoundingClientRect();
    limit(100 * (vertical ? (e.clientX - area.left) / area.width : (e.clientY - area.top) / area.height));
  };
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const delta =
      e.key === (vertical ? 'ArrowLeft' : 'ArrowUp') ? -2 : e.key === (vertical ? 'ArrowRight' : 'ArrowDown') ? 2 : 0;
    if (delta || e.key === 'Home') {
      e.preventDefault();
      limit(delta ? value + delta : initial);
    }
  };
  return (
    <div
      className="studio-splitter"
      tabIndex={0}
      role="separator"
      aria-label={label}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-valuemin={28}
      aria-valuemax={72}
      aria-valuenow={value}
      onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={drag}
      onKeyDown={move}
      onDoubleClick={() => onChange(initial)}
      title={label + ' · 双击复位'}
    />
  );
}
