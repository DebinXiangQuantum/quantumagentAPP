/** ResultArtifactBody / CodeArtifactBody：计算结果卡片 & 代码卡片。 */
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ResultArtifactBody } from './ResultArtifactBody';
import { CodeArtifactBody } from './CodeArtifactBody';
import { useAppStore as useStudioStore } from '../molecule-studio/store/appStore';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// 样式源文本：断言 v1.49 的卡片高度 / caption 换行规则（vitest cwd = frontend/）
const chatCss = readFileSync(join(process.cwd(), 'src/styles/chat.css'), 'utf-8');

const RESULT = {
  label: 'H₂O 计算结果',
  kind: 'chemflow',
  status: 'ok',
  energy_hartree: -75.012345,
  metrics: [
    { label: 'VQE 能量', value: '-75.012345', unit: 'Ha' },
    { label: '基组', value: 'sto-3g', unit: '' },
  ],
  notes: ['决策：stop'],
  lines: ['ENERGY_HARTREE= -75.012345'],
  run_id: 'h2o_n3e2',
};

describe('ResultArtifactBody', () => {
  it('渲染能量 + 指标行 + 备注 + 输出摘要；不再有「查看轨迹」按钮', () => {
    render(<ResultArtifactBody payload={RESULT} />);
    expect(screen.getByTestId('result-card-energy').textContent).toContain('-75.012345');
    expect(screen.getByTestId('result-card').textContent).toContain('VQE 能量');
    expect(screen.getByTestId('result-card').textContent).toContain('决策：stop');
    expect(screen.getByTestId('result-card-lines').textContent).toContain('ENERGY_HARTREE');
    expect(screen.queryByTestId('result-card-trajectory')).toBeNull();
  });

  it('畸形载荷不崩溃', () => {
    render(<ResultArtifactBody payload={null} />);
    expect(screen.getByTestId('result-card')).toBeInTheDocument();
  });
});

describe('CodeArtifactBody', () => {
  it('渲染代码；QCL 代码可一键在分子画板打开', () => {
    useStudioStore.getState().clearInjection();
    render(
      <CodeArtifactBody
        payload={{ language: 'qcl', code: "m = qcl.Molecule('H 0 0 0', 'sto-3g')", label: 'QCL 代码' }}
      />,
    );
    expect(screen.getByTestId('code-card-code').textContent).toContain('qcl.Molecule');
    expect(screen.getByTestId('code-card-lang').textContent).toBe('qcl');
    fireEvent.click(screen.getByTestId('code-card-open'));
    expect(window.location.hash).toBe('#/molecule-studio');
    expect(useStudioStore.getState().injection?.format).toBe('qcl');
    expect(useStudioStore.getState().injection?.content).toContain('qcl.Molecule');
    useStudioStore.getState().clearInjection();
    window.location.hash = '';
  });

  it('python 复现脚本：没有「在分子画板打开」按钮', () => {
    render(<CodeArtifactBody payload={{ language: 'python', code: 'from pyscf import gto' }} />);
    expect(screen.getByTestId('code-card-code').textContent).toContain('pyscf');
    expect(screen.queryByTestId('code-card-open')).toBeNull();
  });
});

describe('v1.49 卡片布局（chat.css 源文本）', () => {
  it('单卡按内容自适应高度，只有同排 ≥2 张卡时才锁 460 高', () => {
    expect(chatCss).toContain('.message__artifacts > .artifact-card {');
    expect(chatCss).toMatch(/\.message__artifacts > \.artifact-card \{[^}]*height: auto;/);
    expect(chatCss).toMatch(
      /\.message__artifacts:has\(> \.artifact-card \+ \.artifact-card\)\s*> \.artifact-card:has\(\.artifact-card__body\):not\(:last-child:nth-child\(odd\)\) \{[^}]*min-height: 460px;/,
    );
  });

  it('代码卡片 caption 与语言徽标同排（不强制独占一行）', () => {
    expect(chatCss).toMatch(/\.code-card__caption \{[^}]*flex: 1 1 auto;/);
    expect(chatCss).not.toMatch(/\.code-card__caption \{[^}]*flex: 1 1 100%;/);
  });
});
