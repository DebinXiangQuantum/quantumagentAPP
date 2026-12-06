import type { ReactNode } from 'react';
import { AlertIcon, InfoIcon } from './icons';

interface Props {
  tone: 'info' | 'warning' | 'danger';
  title?: ReactNode;
  children: ReactNode;
}

export function Alert({ tone, title, children }: Props) {
  return (
    <div className={`alert alert-${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      {tone === 'info' ? <InfoIcon className="alert-icon" /> : <AlertIcon className="alert-icon" />}
      <div>
        {title && <div className="alert-title">{title}</div>}
        <div>{children}</div>
      </div>
    </div>
  );
}
