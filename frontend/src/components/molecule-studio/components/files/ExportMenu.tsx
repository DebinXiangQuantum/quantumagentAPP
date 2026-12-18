/**
 * 分子与 QCL 下载菜单。current 为父级维护的有效画板快照，code 为当前编辑代码。
 * disabled 用于生成中/编辑未同步状态；每次点击重新验证快照，禁止下载无效结构。
 * 键盘支持 Enter/Space 打开、上下箭头/Home/End 移动、Escape 关闭并还原焦点。
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { BoardSnapshot } from '../../store/appStore';
import { errorMessage } from '../../utils/format';
import { createExport, downloadFile, type ExportFormat } from './utils';
import './files.css';

export interface ExportMenuProps {
  current: BoardSnapshot | null;
  code: string;
  disabled?: boolean;
  /** icon = 平台顶栏图标按钮；button = 工作台内文字按钮。 */
  variant?: 'button' | 'icon';
}
const choices: ReadonlyArray<{ format: ExportFormat; label: string }> = [
  { format: 'xyz', label: '3D XYZ' },
  { format: 'mol', label: '2D MOL' },
  { format: 'sdf', label: '3D SDF' },
  { format: 'qcl', label: 'QCL · .py' },
];

/** 用同一个序列化边界推导可用性和实际下载内容，避免按钮误导。 */
export function ExportMenu({ current, code, disabled = false, variant = 'button' }: ExportMenuProps) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const availability = choices.map((choice) => {
    try {
      createExport(choice.format, current, code);
      return { ...choice, error: null };
    } catch (reason) {
      return { ...choice, error: errorMessage(reason) };
    }
  });

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  /** 菜单方向键只访问可用项；Tab 继续系统焦点顺序并关闭菜单。 */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
      return;
    }
    if (event.key === 'Tab') {
      setOpen(false);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
    items[next].focus();
  };

  return (
    <div className="studio-export" ref={root}>
      <button
        type="button"
        className={variant === 'icon' ? 'topbar__icon' : 'btn'}
        ref={trigger}
        disabled={disabled || availability.every((choice) => !!choice.error)}
        aria-label="下载分子"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={`${id}-menu`}
        data-testid="studio-download"
        data-tip={variant === 'icon' ? '下载分子' : undefined}
        title={variant === 'icon' ? '下载分子' : undefined}
        onClick={() => {
          setOpen((value) => !value);
          setError(null);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        {variant === 'icon' ? (
          <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 2v8M8 10l3-3M8 10 5 7" fill="none" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="svg-stroke-current" />
            <path d="M2.8 11.6v1.2h10.4v-1.2" fill="none" strokeWidth="1.4" strokeLinecap="round" className="svg-stroke-current" />
          </svg>
        ) : (
          '下载分子'
        )}
      </button>
      {open && !disabled && (
        <div
          ref={menu}
          className="studio-export-menu"
          role="menu"
          aria-label="下载格式"
          id={`${id}-menu`}
          onKeyDown={onKeyDown}
        >
          {availability.map((choice) => (
            <button
              key={choice.format}
              type="button"
              role="menuitem"
              disabled={!!choice.error}
              title={choice.error ?? `下载 ${choice.label}`}
              onClick={() => {
                if (disabled) return;
                try {
                  downloadFile(createExport(choice.format, current, code));
                  setOpen(false);
                  trigger.current?.focus();
                } catch (reason) {
                  setError(errorMessage(reason));
                }
              }}
            >
              {choice.label}
            </button>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="studio-files-error">
          {error}
        </p>
      )}
    </div>
  );
}
