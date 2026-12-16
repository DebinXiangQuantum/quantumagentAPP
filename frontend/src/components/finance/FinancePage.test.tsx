/** FinancePage.test.tsx —— 「量子金融」iframe 页（v1.29）。 */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { FinancePage } from './FinancePage';

describe('FinancePage 量子金融', () => {
  it('渲染标题与嵌入量子金融平台的 iframe，并提供新窗口打开链接', () => {
    render(<FinancePage />);
    expect(screen.getByTestId('finance-page')).toBeInTheDocument();
    const frame = screen.getByTestId('finance-frame') as HTMLIFrameElement;
    expect(frame.getAttribute('src')).toContain('/quantumFinance/');
    const link = screen.getByTestId('finance-open-new') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe(frame.getAttribute('src'));
    expect(link.getAttribute('target')).toBe('_blank');
  });
});
