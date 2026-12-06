/// <reference lib="webworker" />
/**
 * 化学运算 Worker：OpenChemLib 的构象生成与力场优化较耗时（数百毫秒到 1 秒），
 * 放在 Worker 里避免卡住画板。
 */
import { generate3DFromMolfile, idcodeOf, to2D } from '../oclOps';
import type { ChemRequest, ChemResponse } from './protocol';

type OCL = typeof import('openchemlib');

let oclPromise: Promise<OCL> | null = null;
let resourcesPromise: Promise<void> | null = null;

function loadOcl(): Promise<OCL> {
  oclPromise ??= import('openchemlib');
  return oclPromise;
}

async function loadOclWithResources(url: string): Promise<OCL> {
  const OCL = await loadOcl();
  resourcesPromise ??= OCL.Resources.registerFromUrl(url);
  await resourcesPromise;
  return OCL;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = async (event: MessageEvent<ChemRequest>) => {
  const { id, op, resourcesUrl } = event.data;
  let response: ChemResponse;
  try {
    switch (op.type) {
      case 'generate3D':
        response = { id, ok: true, result: generate3DFromMolfile(await loadOclWithResources(resourcesUrl), op.molfile) };
        break;
      case 'to2D':
        response = { id, ok: true, result: to2D(await loadOcl(), op.molfile) };
        break;
      case 'idcode':
        response = { id, ok: true, result: idcodeOf(await loadOcl(), op.molfile) };
        break;
      case 'warmup':
        await loadOclWithResources(resourcesUrl);
        response = { id, ok: true, result: true };
        break;
    }
  } catch (err) {
    response = { id, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  ctx.postMessage(response);
};
