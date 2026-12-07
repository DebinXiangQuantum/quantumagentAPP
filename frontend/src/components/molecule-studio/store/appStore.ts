import { create } from 'zustand';
import type { MoleculeData } from '../chem/model';

export type TabId = 'board' | 'qcl' | 'upload';

/** 「在画板中编辑」时从标签 2 / 3 送到标签 1 的内容。 */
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
  format: 'qcl' | 'molfile' | 'sdf' | 'xyz' | 'mol2' | 'pdb';
  content: string;
  label: string;
}

export type StudioFormat = StudioInjection['format'];

/** Agent 推送的结构文件：上传标签直接按真实文件载入。 */
export interface UploadDraft {
  nonce: number;
  fileName: string;
  content: string;
}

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
  label: string;
}

interface AppState {
  activeTab: TabId;
  setActiveTab: (tab: TabId) => void;
  handoff: BoardHandoff | null;
  sendToBoard: (h: Omit<BoardHandoff, 'nonce'>) => void;
  clearHandoff: () => void;
  /** Agent 推送的内容（MoleculeStudio 消费后调用 clearInjection）。 */
  injection: StudioInjection | null;
  injectFromAgent: (i: Omit<StudioInjection, 'nonce'>) => void;
  clearInjection: () => void;
  /** QCL 标签的预填代码（Agent 推送时写入）。 */
  qclDraft: { text: string; nonce: number } | null;
  /** Agent 推送的结构文件草稿（UploadTab 消费后清空）。 */
  uploadDraft: UploadDraft | null;
  clearUploadDraft: () => void;
  /** 画板当前结构快照。 */
  current: BoardSnapshot | null;
  setCurrent: (c: BoardSnapshot | null) => void;
}

let nonce = 0;

export const useAppStore = create<AppState>((set) => ({
  activeTab: 'board',
  setActiveTab: (activeTab) => set({ activeTab }),
  handoff: null,
  sendToBoard: (h) => set({ handoff: { ...h, nonce: ++nonce }, activeTab: 'board' }),
  clearHandoff: () => set({ handoff: null }),
  injection: null,
  injectFromAgent: (i) =>
    set(() => {
      const n = ++nonce;
      if (i.format === 'qcl') {
        return { injection: { ...i, nonce: n }, qclDraft: { text: i.content, nonce: n } };
      }
      return {
        injection: { ...i, nonce: n },
        uploadDraft: { nonce: n, fileName: draftFileName(i), content: i.content },
      };
    }),
  clearInjection: () => set({ injection: null }),
  qclDraft: null,
  uploadDraft: null,
  clearUploadDraft: () => set({ uploadDraft: null }),
  current: null,
  setCurrent: (current) => set({ current }),
}));
