import type { Generate3DResult, To2DResult } from '../oclOps';

export type ChemOp =
  | { type: 'generate3D'; molfile: string }
  | { type: 'to2D'; molfile: string }
  | { type: 'idcode'; molfile: string }
  | { type: 'warmup' };

export interface ChemRequest {
  id: number;
  op: ChemOp;
  /** OpenChemLib 静态资源（构象库、力场参数）的地址 */
  resourcesUrl: string;
}

export type ChemResponse =
  | { id: number; ok: true; result: Generate3DResult | To2DResult | string | null | true }
  | { id: number; ok: false; error: string };
