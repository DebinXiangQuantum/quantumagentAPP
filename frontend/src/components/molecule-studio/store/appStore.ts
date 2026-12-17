import { create } from 'zustand';
import type { MoleculeData } from '../chem/model';

import type { StructureFile } from '../components/files/utils';
import type { StudioRun } from '../../../api/client';

/** 各输入来源交给同一画板的坐标与拓扑。 */
export interface BoardHandoff {
  nonce: number;
  /** 2D Molfile（隐去氢原子），送入 Ketcher */
  molfile2d: string;
  /** 结构编码：画板内容与它一致时，沿用原有 3D 坐标而不重新生成 */
  idcode: string;
  molecule: MoleculeData;
  label: string;
}

/** Agent（或子 Agent）通过 `open_molecule_board` 推送到画板的内容。 */
export interface StudioInjection {
  nonce: number;
  history?: StudioRun;
  format: 'qcl' | 'molfile' | 'sdf' | 'xyz' | 'mol2' | 'pdb';
  content: string;
  label: string;
}

export type StudioFormat = StudioInjection['format'];

const FILE_EXT: Record<Exclude<StudioFormat, 'qcl'>, string> = {
  molfile: 'mol',
  sdf: 'sdf',
  xyz: 'xyz',
  mol2: 'mol2',
  pdb: 'pdb',
};

/** 由 label/格式生成一个有扩展名、可直接解析的文件名。 */
export function draftFileName(i: Pick<StudioInjection, 'format' | 'label'>): string {
  if (i.format === 'qcl') return 'agent.qcl';
  const ext = FILE_EXT[i.format];
  const base = (i.label || 'agent')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
  const safe = base || 'agent';
  return safe.toLowerCase().endsWith(`.${ext}`) ? safe : `${safe}.${ext}`;
}

/** 当前画板上的结构快照（供「把结构发给 Agent」回传给对话）。 */
export interface BoardSnapshot {
  molecule: MoleculeData;
  /** 2D Molfile；画板尚未生成时为 null */
  molfile2d: string | null;
  idcode?: string;
  label: string;
}

/** 仅保存在当前登录会话；用源码快照识别过期结果，不在浏览器永久存储科学数据。 */
export interface RunSnapshot {
  code: string;
  result: StudioRun;
  fromAgent?: boolean;
}
/** 仅在内存中保存最近一次有效结构。返回对话再进画板时恢复独立工作区。 */
export type Loaded = {
  kind: 'file' | 'result';
  file: StructureFile;
  index: number;
  structure: Omit<BoardHandoff, 'nonce'>;
};
export type StudioSource = Loaded | { kind: 'board'; structure?: Omit<BoardHandoff, 'nonce'> } | null;

interface AppState {
  draft: StudioSource;
  program: string;
  run: RunSnapshot | null;
  injection: StudioInjection | null;
  injectFromAgent: (i: Omit<StudioInjection, 'nonce'>) => void;
  clearInjection: () => void;
  current: BoardSnapshot | null;
  setCurrent: (c: BoardSnapshot | null) => void;
}
let nonce = 0;

export const useAppStore = create<AppState>((set) => ({
  draft: null,
  program: '',
  run: null,
  injection: null,
  injectFromAgent: (i) => set({ injection: { ...i, nonce: ++nonce } }),
  clearInjection: () => set({ injection: null }),
  current: null,
  setCurrent: (current) => set({ current }),
}));
