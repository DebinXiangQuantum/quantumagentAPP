/** 硬件拓扑 / 任务 DAG 页面排版契约：两项页面网格一行最多三个。 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/styles/inspector.css'), 'utf8');

describe('inspector.css 页面排版', () => {
  it('硬件拓扑卡片与任务 DAG 列表一行最多三个，窄屏降为 2/1 列', () => {
    expect(css).toMatch(
      /\.hw-host__grid \{[^}]*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/,
    );
    expect(css).toMatch(
      /\.inspector-panel__dags \{[^}]*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/,
    );
    expect(css).toContain('@media (max-width: 1200px)');
    expect(css).toContain('@media (max-width: 760px)');
  });
});
