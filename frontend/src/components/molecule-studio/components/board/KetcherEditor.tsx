/**
 * Ketcher 画板（单独成块，按需懒加载：Ketcher 与 Indigo WASM 共约 10 MB）。
 * 使用 standalone 模式：Indigo 在浏览器内以 WebAssembly 运行，不依赖后端。
 */
import { Editor, type ButtonsConfig } from 'ketcher-react';
import type { Ketcher } from 'ketcher-core';
import { StandaloneStructServiceProvider } from 'ketcher-standalone/dist/binaryWasm';
import editorCss from 'ketcher-react/dist/index.css?inline';

const structServiceProvider = new StandaloneStructServiceProvider();

/** 隐藏与有机小分子无关的功能：反应、R 基团、S 基团、形状、文本、自带 3D 查看器、图片识别等。 */
const HIDDEN_BUTTONS = [
  'reaction-plus',
  'arrows',
  'reaction-mapping-tools',
  'reaction-automap',
  'reaction-map',
  'reaction-unmap',
  'rgroup',
  'rgroup-label',
  'rgroup-fragment',
  'rgroup-attpoints',
  'sgroup',
  'shape',
  'shape-ellipse',
  'shape-rectangle',
  'shape-line',
  'text',
  'miew',
  'recognize',
  'fullscreen',
] as const;

const BUTTONS = Object.fromEntries(HIDDEN_BUTTONS.map((name) => [name, { hidden: true }])) as ButtonsConfig;

interface Props {
  onInit: (ketcher: Ketcher) => void;
  onError: (message: string) => void;
}

export default function KetcherEditor({ onInit, onError }: Props) {
  return (
    <>
      <style>{editorCss}</style>
      <Editor
        staticResourcesUrl={import.meta.env.BASE_URL}
        structServiceProvider={structServiceProvider}
        errorHandler={onError}
        buttons={BUTTONS}
        disableMacromoleculesEditor
        onInit={onInit}
      />
    </>
  );
}
