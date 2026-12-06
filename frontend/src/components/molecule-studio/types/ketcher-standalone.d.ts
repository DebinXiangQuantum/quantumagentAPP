// ketcher-standalone 的 package.json exports 没有声明类型入口，这里补上用到的部分。
declare module 'ketcher-standalone/dist/binaryWasm' {
  import type { ServiceMode, StructService, StructServiceProvider } from 'ketcher-core';

  export class StandaloneStructServiceProvider implements StructServiceProvider {
    mode: ServiceMode;
    createStructService(options: unknown): StructService;
  }
}
