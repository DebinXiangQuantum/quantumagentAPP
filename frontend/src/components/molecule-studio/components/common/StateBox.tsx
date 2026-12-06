import type { ReactNode } from 'react';
import { AlertIcon, AtomIcon } from './icons';

interface Props {
  kind: 'empty' | 'loading' | 'error';
  message: ReactNode;
  /** 叠加在已有内容上（加载中时保留旧内容可见） */
  overlay?: boolean;
  action?: ReactNode;
}

/** 数据区的三种非理想状态：空、加载中、出错。 */
export function StateBox({ kind, message, overlay, action }: Props) {
  return (
    <div
      className={`state-box${overlay ? ' overlay' : ''}${kind === 'error' ? ' error' : ''}`}
      role={kind === 'error' ? 'alert' : 'status'}
      aria-live="polite"
    >
      {kind === 'loading' ? (
        <span className="spinner" aria-hidden="true" />
      ) : kind === 'error' ? (
        <AlertIcon size={28} className="state-icon" />
      ) : (
        <AtomIcon size={32} className="state-icon" />
      )}
      <div>{message}</div>
      {action}
    </div>
  );
}
