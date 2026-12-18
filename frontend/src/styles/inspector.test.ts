/** 硬件拓扑 / 任务 DAG 页面排版契约：卡片最多三列，DAG 两列更宽松，窄屏再降级。 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/styles/inspector.css'), 'utf8');

describe('inspector.css 页面排版', () => {
  it('硬件卡片最多三列且限制宽度，任务 DAG 两列避免挤压', () => {
    expect(css).toMatch(
      /\.hw-host__grid \{[^}]*grid-template-columns: repeat\(3, minmax\(0, 320px\)\)/,
    );
    expect(css).toMatch(
      /\.inspector-panel__dags \{[^}]*grid-template-columns: repeat\(2, minmax\(520px, 1fr\)\)/,
    );
    expect(css).toContain('@media (max-width: 1280px)');
    expect(css).toContain('@media (max-width: 1200px)');
    expect(css).toContain('@media (max-width: 760px)');
  });
});
