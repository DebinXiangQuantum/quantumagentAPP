import { readFileSync } from 'node:fs';
import { setInlineResourceLoader } from '../chem/chemService';

// jsdom 没有排版：CodeMirror 测量文字位置时会调用 Range 的这两个方法
if (typeof Range !== 'undefined') {
  const emptyRect = { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) };
  Range.prototype.getClientRects ??= () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => emptyRect as DOMRect;
}

// 测试环境没有 Worker 和 fetch 本地文件的能力：直接读取 OpenChemLib 的静态资源。
setInlineResourceLoader(async (OCL) => {
  OCL.Resources.register(readFileSync('node_modules/openchemlib/dist/resources.json', 'utf8'));
});
