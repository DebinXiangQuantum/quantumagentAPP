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

interface AppState {
  activeTab: TabId;
  setActiveTab: (tab: TabId) => void;
  handoff: BoardHandoff | null;
  sendToBoard: (h: Omit<BoardHandoff, 'nonce'>) => void;
  clearHandoff: () => void;
}

let nonce = 0;

export const useAppStore = create<AppState>((set) => ({
  activeTab: 'board',
  setActiveTab: (activeTab) => set({ activeTab }),
  handoff: null,
  sendToBoard: (h) => set({ handoff: { ...h, nonce: ++nonce }, activeTab: 'board' }),
  clearHandoff: () => set({ handoff: null }),
}));
