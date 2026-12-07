import { beforeEach, describe, expect, it } from 'vitest';
import { useAppStore } from './appStore';

describe('分子画板 store：Agent 推送与画板快照', () => {
  beforeEach(() => {
    useAppStore.setState({
      activeTab: 'board', handoff: null, injection: null, qclDraft: null, uploadDraft: null, current: null,
    });
  });

  it('QCL 推送：写入 qclDraft 并保留 injection', () => {
    useAppStore.getState().injectFromAgent({ format: 'qcl', content: 'm = qcl.Molecule(...)', label: '水' });
    const s = useAppStore.getState();
    expect(s.injection?.format).toBe('qcl');
    expect(s.qclDraft?.text).toContain('qcl.Molecule');
    expect(s.injection?.label).toBe('水');
    useAppStore.getState().clearInjection();
    expect(useAppStore.getState().injection).toBeNull();
    expect(useAppStore.getState().qclDraft?.text).toContain('qcl.Molecule');
  });

  it('结构推送：写 uploadDraft（真实文件名 + 内容），不写 qclDraft', () => {
    useAppStore.getState().injectFromAgent({ format: 'xyz', content: '1\nwater\nO 0 0 0', label: 'w' });
    const s = useAppStore.getState();
    expect(s.injection?.format).toBe('xyz');
    expect(s.qclDraft).toBeNull();
    expect(s.uploadDraft?.fileName).toBe('w.xyz');
    expect(s.uploadDraft?.content).toContain('water');
    s.clearUploadDraft();
    expect(useAppStore.getState().uploadDraft).toBeNull();
  });

  it('sendToBoard 切到画板标签并记录 nonce', () => {
    useAppStore.setState({ activeTab: 'qcl' });
    useAppStore.getState().sendToBoard({
      molfile2d: 'molfile', idcode: 'idcode',
      molecule: {
        name: '', atoms: [{ element: 'O', charge: 0, radical: 0 }], bonds: [], coords: [[0, 0, 0]],
        totalCharge: 0, multiplicity: 1, source: { kind: 'board', label: '' },
        bondsPerceived: false, geometryGenerated: true, warnings: [],
      },
      label: 'O',
    });
    expect(useAppStore.getState().activeTab).toBe('board');
    expect(useAppStore.getState().handoff?.nonce).toBeGreaterThan(0);
  });
});
