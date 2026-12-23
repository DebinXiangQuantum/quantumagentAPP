/** 统一页面的消息注入和精确的历史结果对应关系。 */
import { beforeEach, describe, expect, it } from 'vitest';
import { act } from '@testing-library/react';
import { clearStudioSession, rehydrateStudio, useAppStore, draftFileName } from './appStore';
import { linkResult } from '../utils/history';
beforeEach(() => clearStudioSession());
describe('工作台数据', () => {
  it('重复进入会生成新 nonce，消费推送不能暗中替换当前代码', () => {
    const state = useAppStore.getState();
    useAppStore.setState({ program: 'original' });
    const value = { format: 'qcl' as const, content: 'new', label: '代码' };
    state.injectFromAgent(value);
    const n = useAppStore.getState().injection!.nonce;
    state.clearInjection();
    expect(useAppStore.getState().injection).toBeNull();
    state.injectFromAgent(value);
    expect(useAppStore.getState().injection!.nonce).toBeGreaterThan(n);
    expect(useAppStore.getState().program).toBe('original');
  });
  it('导入标签不能构成路径，格式扩展名不重复', () => {
    expect(draftFileName({ format: 'xyz', label: 'a/b:c.xyz' })).toBe('a b c.xyz');
    expect(draftFileName({ format: 'molfile', label: '水分子' })).toBe('水分子.mol');
  });
  it('按同一条助手消息中相同 run_id 找历史结果，不凭卡片顺序猜测', () => {
    const code = { id: 'a-1', type: 'code', title: 'QCL', payload: { language: 'qcl', run_id: 'a', code: 'print(1)' } };
    const result = {
      id: 'a-2',
      type: 'result',
      title: 'QCL',
      payload: { kind: 'qcl', run_id: 'b', status: 'ok', stdout: 'wrong' },
    };
    expect(linkResult(code, [result, code])).toBe(code);
    const yes = { ...result, payload: { ...result.payload, run_id: 'a', stdout: 'exact' } };
    expect(linkResult(code, [yes, code, result]).payload).toMatchObject({ history: { status: 'ok', stdout: 'exact' } });
    expect(
      linkResult({ ...code, payload: { ...code.payload, run_id: null } }, [yes, result]).payload,
    ).not.toHaveProperty('history');
  });
});

  it('刷新能从会话缓存恢复源码、结果与结构，退出时按账号清除', () => {
    const run = { code: 'print(1)', result: { run_id: 'r1', status: 'ok' as const, stdout: 'ans', stderr: '' } };
    const current = {
      molecule: { atoms: ['C'], coords: [[0, 0, 0]], bonds: [], charge: 0, spin: 0 } as unknown as import('../chem/model').MoleculeData,
      molfile2d: 'mol',
      idcode: 'abc',
      label: '甲烷',
    };
    useAppStore.setState({ program: 'print(1)', run, current, draft: { kind: 'board', structure: current } });
    act(() => window.dispatchEvent(new Event('pagehide')));
    useAppStore.setState(useAppStore.getInitialState());
    rehydrateStudio();
    expect(useAppStore.getState().program).toBe('print(1)');
    expect(useAppStore.getState().run).toEqual(run);
    expect(useAppStore.getState().current).toEqual(current);
    expect(useAppStore.getState().draft).toEqual({ kind: 'board', structure: current });
    clearStudioSession();
    expect(useAppStore.getState().program).toBe('');
    expect(sessionStorage.getItem('qap.molecule-studio.v1.anon')).toBeNull();
  });
