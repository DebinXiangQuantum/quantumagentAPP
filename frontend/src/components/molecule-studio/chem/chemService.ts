/**
 * 化学运算服务：浏览器里走 Web Worker，测试环境（无 Worker）直接在当前线程运行。
 */
import resourcesUrl from '@ocl-resources?url';
import { generate3DFromMolfile, idcodeOf, to2D, type Generate3DResult, type To2DResult } from './oclOps';
import type { ChemOp, ChemRequest, ChemResponse } from './worker/protocol';

export interface ChemService {
  generate3D(molfile: string): Promise<Generate3DResult | null>;
  to2D(molfile: string): Promise<To2DResult>;
  idcode(molfile: string): Promise<string>;
  /** 预先加载 OpenChemLib 与静态资源，缩短第一次生成 3D 的等待 */
  warmup(): Promise<void>;
  dispose?(): void;
}

type OCL = typeof import('openchemlib');
type ResourceLoader = (OCL: OCL) => Promise<void>;

let resourceLoader: ResourceLoader = (OCL) => OCL.Resources.registerFromUrl(resourcesUrl);

/** 测试里改用读本地文件的方式注册资源。 */
export function setInlineResourceLoader(loader: ResourceLoader): void {
  resourceLoader = loader;
}

function createInlineService(): ChemService {
  let oclPromise: Promise<OCL> | null = null;
  let resources: Promise<void> | null = null;
  const ocl = () => (oclPromise ??= import('openchemlib'));
  const ocl3D = async () => {
    const OCL = await ocl();
    resources ??= resourceLoader(OCL);
    await resources;
    return OCL;
  };
  return {
    generate3D: async (molfile) => generate3DFromMolfile(await ocl3D(), molfile),
    to2D: async (molfile) => to2D(await ocl(), molfile),
    idcode: async (molfile) => idcodeOf(await ocl(), molfile),
    warmup: async () => {
      await ocl3D();
    },
  };
}

function createWorkerService(): ChemService {
  const worker = new Worker(new URL('./worker/chem.worker.ts', import.meta.url), { type: 'module' });
  let nextId = 1;
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let closed: Error | null = null;
  // 页面退出或 worker 加载失败时，结束所有等待中的运算，下一次打开时重新创建。
  const stop = (reason: Error) => {
    closed = reason;
    worker.terminate();
    pending.forEach((p) => p.reject(reason));
    pending.clear();
    if (service === client) service = null;
  };
  worker.onmessage = (event: MessageEvent<ChemResponse>) => {
    const msg = event.data;
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.error));
  };
  worker.onerror = (event) => {
    stop(new Error(event.message || '化学运算模块加载失败。'));
  };
  const call = <T>(op: ChemOp): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (closed) {
        reject(closed);
        return;
      }
      const id = nextId++;
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      const req: ChemRequest = { id, op, resourcesUrl: new URL(resourcesUrl, window.location.href).href };
      worker.postMessage(req);
    });
  const client: ChemService = {
    generate3D: (molfile) => call<Generate3DResult | null>({ type: 'generate3D', molfile }),
    to2D: (molfile) => call<To2DResult>({ type: 'to2D', molfile }),
    idcode: (molfile) => call<string>({ type: 'idcode', molfile }),
    warmup: () => call<true>({ type: 'warmup' }).then(() => undefined),
    dispose: () => stop(new Error('分子画板已关闭。')),
  };
  return client;
}

let service: ChemService | null = null;

export function getChemService(): ChemService {
  if (!service) {
    const canUseWorker = typeof Worker !== 'undefined' && import.meta.env.MODE !== 'test';
    service = canUseWorker ? createWorkerService() : createInlineService();
  }
  return service;
}

/** 释放本次画板会话的 worker 与资源引用。未打开画板时不会创建 worker。 */
export function disposeChemService(): void {
  service?.dispose?.();
  service = null;
}
