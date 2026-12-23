import { create } from 'zustand';
import { getStoredAuthUser } from '../../../api/client';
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

/** 刷新页面保留当前账号的源码、结果与画板结构；按用户隔离，退出即清除。 */
const STUDIO_STORAGE_PREFIX = 'qap.molecule-studio.v1.';
const MAX_PERSIST_CHARS = 2_000_000;
const STATUS = new Set(['running', 'ok', 'failed', 'cancelled', 'timeout']);
type Persisted = Pick<AppState, 'program' | 'run' | 'draft' | 'current'>;

function storageKey(userId?: string): string {
  return STUDIO_STORAGE_PREFIX + (userId ?? getStoredAuthUser()?.id ?? 'anon');
}

function readPersisted(userId?: string): Persisted | null {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(storageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Persisted>;
    const run = parsed.run && typeof parsed.run === 'object' &&
      parsed.run.result && STATUS.has(parsed.run.result.status)
      ? parsed.run : null;
    const current = parsed.current && typeof parsed.current === 'object' &&
      parsed.current.molecule && Array.isArray(parsed.current.molecule.atoms)
      ? parsed.current : null;
    const draft = parsed.draft && typeof parsed.draft === 'object' &&
      (parsed.draft.kind === 'board' || parsed.draft.kind === 'file' || parsed.draft.kind === 'result')
      ? parsed.draft : null;
    return { program: typeof parsed.program === 'string' ? parsed.program : '', run, draft, current };
  } catch {
    return null;
  }
}

function writePersisted(state: AppState): void {
  if (typeof sessionStorage === 'undefined') return;
  const payload: Persisted = {
    program: state.program,
    run: state.run,
    draft: state.draft,
    current: state.current,
  };
  let raw = JSON.stringify(payload);
  if (raw.length > MAX_PERSIST_CHARS && payload.run) {
    // 图片和超长日志可能超过 sessionStorage 配额，优先保留代码、结果与结构。
    payload.run = {
      ...payload.run,
      result: {
        ...payload.run.result,
        images: [],
        stdout: payload.run.result.stdout.slice(-80000),
        stderr: payload.run.result.stderr.slice(-80000),
      },
    };
    raw = JSON.stringify(payload);
  }
  if (raw.length <= MAX_PERSIST_CHARS) {
    try {
      sessionStorage.setItem(storageKey(), raw);
    } catch {
      /* 存储受限时静默降级为内存态 */
    }
  }
}

const restored = readPersisted() ?? { program: '', run: null, draft: null, current: null };

export const useAppStore = create<AppState>((set) => ({
  ...restored,
  injection: null,
  injectFromAgent: (i) => set({ injection: { ...i, nonce: ++nonce } }),
  clearInjection: () => set({ injection: null }),
  setCurrent: (current) => set({ current }),
}));

let persistTimer: ReturnType<typeof setTimeout> | null = null;
function flushPersisted(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  writePersisted(useAppStore.getState());
}
useAppStore.subscribe((state, previous) => {
  if (state.program === previous.program && state.run === previous.run &&
      state.draft === previous.draft && state.current === previous.current) return;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(flushPersisted, 250);
});
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushPersisted);
  window.addEventListener('beforeunload', flushPersisted);
}

/** 切换/恢复登录用户时重新载入该用户保存的工作台状态。 */
export function rehydrateStudio(userId?: string): void {
  const next = readPersisted(userId) ?? { program: '', run: null, draft: null, current: null };
  useAppStore.setState({ ...next, injection: null });
}

/** 退出或切换账号时清除内存与当前账号的会话缓存。 */
export function clearStudioSession(userId?: string): void {
  if (typeof sessionStorage !== 'undefined') {
    try {
      sessionStorage.removeItem(storageKey(userId));
    } catch {
      /* 存储受限时忽略 */
    }
  }
  useAppStore.setState({ program: '', run: null, draft: null, current: null, injection: null });
}
