/**
 * setup.ts —— Vitest 全局 setup。
 *
 * 职责：注册 @testing-library/jest-dom 的 vitest 版匹配器
 *      （toBeInTheDocument / toHaveAttribute 等），并为每个用例注入
 *      设计 token 的 <style>（与 main.tsx 行为一致，保证 var() 可解析环境尽量接近真实）。
 */
import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { injectTokenStyles } from '../styles/tokens';

// Node 22+ 在无 --localstorage-file 时把全局 localStorage 置为不可用，
// jsdom 也未覆盖它，导致依赖 localStorage 的用例报 "Cannot read properties of undefined"。
// 这里在测试环境补一个内存版 Storage（生产浏览器天然具备，不受影响）。
function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => map.delete(k),
    setItem: (k, v) => map.set(k, String(v)),
  } as Storage;
}
if (typeof globalThis.localStorage === 'undefined' || globalThis.localStorage === null) {
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true });
}
if (typeof globalThis.sessionStorage === 'undefined' || globalThis.sessionStorage === null) {
  Object.defineProperty(globalThis, 'sessionStorage', { value: memoryStorage(), configurable: true });
}

if (typeof document !== 'undefined') injectTokenStyles(document);

// RTL 自动卸载：避免用例间 DOM 泄漏（jsdom 无真实导航）。
afterEach(() => {
  cleanup();
});
