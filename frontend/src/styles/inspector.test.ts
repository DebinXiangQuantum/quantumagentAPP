/** 硬件拓扑 / 任务 DAG 页面排版契约：卡片最多三列，任务列表三列，详情独占整行，窄屏降级。 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/styles/inspector.css'), 'utf8');

describe('inspector.css 页面排版', () => {
  it('硬件卡片最多三列且限制宽度，任务列表固定三列、详情独占整行', () => {
    expect(css).toMatch(
      /\.hw-host__grid \{[^}]*grid-template-columns: repeat\(3, minmax\(0, 320px\)\)/,
    );
    expect(css).toMatch(
      /\.inspector-panel__dags \{[^}]*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/,
    );
    expect(css).toMatch(/\.dag-detail \{[^}]*width: 100%/);
    expect(css).toMatch(/\.dag-view__canvas \{[^}]*overflow: hidden/);
    expect(css).toContain('@media (max-width: 1280px)');
    expect(css).toContain('@media (max-width: 1200px)');
    expect(css).toContain('@media (max-width: 760px)');
  });
});
