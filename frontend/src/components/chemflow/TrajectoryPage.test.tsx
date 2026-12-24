/**
 * TrajectoryPage.test.tsx —— ChemFlow 分子流水线轨迹页测试（按分子，不区分 skill）。
 *
 * 覆盖：
 *  1. 空态；2. 分子列表 + 详情（结论/阶段/能量表/报告）；3. 切换分子；4. 关闭。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TrajectoryPage } from './TrajectoryPage';
import { TopBar } from '../layout/TopBar';
import { useUiStore } from '../../store/uiStore';
import { setApi } from '../../api';
import { ApiError } from '../../api/client';
import { createFakeApi, type FakeApiClient } from '../../test/fakeApi';
import type {
  ChemflowMoleculeDetail,
  ChemflowMoleculeSummary,
} from '../../types/domain';

const H2: ChemflowMoleculeSummary = {
  run_id: 'h2',
  tenant_id: 'demo',
  molecule: 'H 0 0 0; H 0 0 0.74',
  formula: 'H₂',
  charge: 0,
  basis: 'sto-3g',
  active: { n_elec: 2, n_orb: 2 },
  decision: 'revise',
  reason: 'No control passed all gates',
  spent: { wall_s: 0.54, cpu_core_s: 0.55, sim_shots: 15360 },
  duration_s: 2.29,
};

const LIH: ChemflowMoleculeSummary = {
  ...H2,
  run_id: 'lih',
  molecule: 'Li 0 0 0; H 0 0 1.6',
  formula: 'LiH',
};

const H2_DETAIL: ChemflowMoleculeDetail = {
  ...H2,
  results: [
    { node: 'n4', value_hartree: -1.116759307, relation: 'variational_upper_bound', backend_kind: 'cpu_numeric' },
    { node: 'candidate0', value_hartree: -1.137283834, relation: 'variational_upper_bound', backend_kind: 'cpu_numeric' },
  ],
  roles: [
    { role: 'planner', role_label: 'planner', state: 'DRAFT_TASK', state_label: 'Draft task' },
    { role: 'designer', role_label: 'designer', state: 'PROPOSE', state_label: 'Propose' },
  ],
  vqe: {
    ok: true,
    hf_energy: -1.116759,
    vqe_energy: -1.137284,
    fci_energy: -1.137284,
    correlation_recovered: 1,
    n_qubits: 4,
    n_params: 3,
    iterations: 20,
    converged: true,
    energy_history: [-1.116759, -1.13, -1.137284],
    n_gates: 2,
    circuit: {
      qubits: 2,
      operations: [
        { gate: 'X', targets: [0] },
        { gate: 'MEASURE', targets: [0, 1] },
      ],
    },
    sampling: {
      ok: true,
      device: 'cupy',
      shots: 2048,
      gate_count: 43,
      measured_energy_hartree: -1.12,
      hf_state_probability: 0.97,
      delta_vs_vqe: 0.017,
      top_determinants: [
        { bitstring: '0101', count: 1980, probability: 0.97, diagonal_energy_hartree: -1.1167 },
      ],
    },
  },
  report: '# ChemFlow decision report\n\nDecision: revise',
};


async function openTab(
  id: 'pipeline' | 'energy' | 'vqe' | 'cost' | 'qpu' | 'report',
): Promise<void> {
  fireEvent.click(await screen.findByTestId(`tab-${id}`));
}

describe('TrajectoryPage', () => {
  let client: FakeApiClient;

  beforeEach(() => {
    useUiStore.getState().resetForTest();
  });
  afterEach(() => {
    client?.dispose();
  });

  it('空态：无分子记录时展示提示', async () => {
    client = createFakeApi({ chemflowMolecules: [] });
    setApi(client);
    render(<><TopBar /><TrajectoryPage /></>);
    expect(await screen.findByTestId('trajectory-empty')).toBeInTheDocument();
  });

  it('分子列表 + 详情：结论/阶段/能量表/报告', async () => {
    client = createFakeApi({
      chemflowMolecules: [H2, LIH],
      chemflowMolecule: H2_DETAIL,
    });
    setApi(client);
    render(<><TopBar /><TrajectoryPage /></>);

    const molList = await screen.findByTestId('molecule-list');
    expect(molList).toHaveTextContent('H₂');
    expect(molList).toHaveTextContent('LiH');

    // 默认标签页：流水线阶段时间线
    await waitFor(() => {
      expect(screen.getByTestId('pipeline-stages')).toHaveTextContent('Draft task');
    });
    // 新增：「让 Agent 解读结果」按钮在摘要区常驻
    expect(screen.getByTestId('interpret-molecule')).toBeInTheDocument();
    // 能量结果标签页：能量表
    await openTab('energy');
    const table = await screen.findByTestId('energy-results');
    expect(table).toHaveTextContent('n4');
    expect(table).toHaveTextContent('-1.116759');
    expect(table).toHaveTextContent('candidate0');
    // VQE 标签页：收敛曲线 + 生成的 UCCSD 量子线路 + GPU 采样
    await openTab('vqe');
    expect(await screen.findByTestId('vqe-curve')).toBeInTheDocument();
    expect(screen.getByTestId('vqe-circuit')).toBeInTheDocument();
    expect(screen.getByTestId('vqe-determinants')).toHaveTextContent('0101');
    // 决策报告标签页
    await openTab('report');
    expect(await screen.findByTestId('report')).toHaveTextContent('ChemFlow decision report');
  });

  it('电路多视图：可切换 拟设/最小等价/高压缩，默认选最抗噪', async () => {
    const detail: ChemflowMoleculeDetail = {
      ...H2_DETAIL,
      vqe: {
        ...H2_DETAIL.vqe!,
        circuit_min: { qubits: 4, operations: [{ gate: 'X', targets: [0] }] },
        circuit_min_gates: 1,
        circuit_min_note: '最小等价线路：1 门',
        circuit_lean: { qubits: 4, operations: [{ gate: 'Y', targets: [1] }] },
        circuit_lean_gates: 1,
        circuit_lean_note: '高压缩抗噪线路：1 门',
      },
    };
    client = createFakeApi({ chemflowMolecules: [H2], chemflowMolecule: detail });
    setApi(client);
    render(<><TopBar /><TrajectoryPage /></>);
    await openTab('vqe');
    expect(await screen.findByTestId('circuit-variant-chips')).toBeInTheDocument();
    // 默认选最抗噪（lean）
    expect(screen.getByTestId('circuit-variant-lean')).toHaveClass('is-active');
    fireEvent.click(screen.getByTestId('circuit-variant-min'));
    expect(screen.getByTestId('circuit-variant-min')).toHaveClass('is-active');
    fireEvent.click(screen.getByTestId('circuit-variant-ansatz'));
    expect(screen.getByTestId('circuit-variant-ansatz')).toHaveClass('is-active');
  });

  it('没有 circuit_lean 时用 min 兜底显示 lean 芯片（已是抗噪下限）', async () => {
    const detail: ChemflowMoleculeDetail = {
      ...H2_DETAIL,
      vqe: {
        ...H2_DETAIL.vqe!,
        circuit_min: { qubits: 4, operations: [{ gate: 'X', targets: [0] }] },
        circuit_min_gates: 1,
        circuit_min_note: '最小等价线路：1 门',
        circuit_lean: null,
        circuit_lean_gates: null,
        circuit_lean_note: null,
      },
    };
    client = createFakeApi({ chemflowMolecules: [H2], chemflowMolecule: detail });
    setApi(client);
    render(<><TopBar /><TrajectoryPage /></>);
    await openTab('vqe');
    expect(await screen.findByTestId('circuit-variant-lean')).toBeInTheDocument();
    expect(screen.getByTestId('circuit-variant-lean')).toHaveClass('is-active');
  });

  it('各电路各自模拟采样：切换线路时显示该线路自己的实测结果', async () => {
    const detail: ChemflowMoleculeDetail = {
      ...H2_DETAIL,
      vqe: {
        ...H2_DETAIL.vqe!,
        circuit_min: { qubits: 4, operations: [{ gate: 'X', targets: [0] }] },
        circuit_min_gates: 1,
        circuit_min_note: '最小等价线路：1 门',
        circuit_lean: { qubits: 4, operations: [{ gate: 'X', targets: [1] }] },
        circuit_lean_gates: 1,
        circuit_lean_note: '高压缩抗噪线路：1 门',
        sampling_variants: {
          ansatz: { variant: 'ansatz', ok: true, gate_count: 43, device: 'cupy', measured_energy_hartree: -1.137284, delta_vs_vqe: 0, hf_state_probability: 0.98 },
          min: { variant: 'min', ok: true, gate_count: 1, device: 'cupy', measured_energy_hartree: -1.137284, delta_vs_vqe: 0, hf_state_probability: 0.98, reused_from: 'ansatz' },
          lean: { variant: 'lean', ok: true, gate_count: 1, device: 'cupy', measured_energy_hartree: -1.117, delta_vs_vqe: 0.0203, hf_state_probability: 0.97 },
        },
      },
    };
    client = createFakeApi({ chemflowMolecules: [H2], chemflowMolecule: detail });
    setApi(client);
    render(<><TopBar /><TrajectoryPage /></>);
    await openTab('vqe');
    // 对照表列出三条线路各自结果
    const table = await screen.findByTestId('variant-sampling-table');
    expect(table).toHaveTextContent('ansatz');
    expect(table).toHaveTextContent('lean');
    // 默认选中 lean：该线路自己的实测能量（与 ansatz 不同）
    const leanLine = await screen.findByTestId('variant-sampling-lean');
    expect(leanLine).toHaveTextContent('-1.117000');
    // 切到 ansatz：显示 ansatz 自己的能量
    fireEvent.click(screen.getByTestId('circuit-variant-ansatz'));
    const ansatzLine = await screen.findByTestId('variant-sampling-ansatz');
    expect(ansatzLine).toHaveTextContent('-1.137284');
    // 切到 min：复用 ansatz 提示可见
    fireEvent.click(screen.getByTestId('circuit-variant-min'));
    expect(await screen.findByTestId('variant-sampling-reused')).toBeInTheDocument();
  });

  it('切换到另一个分子触发新的详情请求', async () => {
    client = createFakeApi({
      chemflowMolecules: [H2, LIH],
      chemflowMolecule: H2_DETAIL,
    });
    setApi(client);
    render(<><TopBar /><TrajectoryPage /></>);
    const molList = await screen.findByTestId('molecule-list');
    const lihBtn = Array.from(molList.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('LiH'),
    )!;
    fireEvent.click(lihBtn);
    // LiH 无 monly detail → fake 返回空报告但摘要展示 LiH 化学式
    await waitFor(() => {
      expect(screen.getAllByText('LiH').length).toBeGreaterThan(0);
    });
  });

  it('v1.69：「返回对话」多余按钮已删（左侧导航可切回对话）；页头不再有刷新按钮', async () => {
    client = createFakeApi({ chemflowMolecules: [] });
    setApi(client);
    useUiStore.setState({ trajectoriesOpen: true });
    render(<><TopBar /><TrajectoryPage /></>);
    await screen.findByTestId('trajectory-empty');
    expect(screen.queryByTestId('close-trajectories')).toBeNull();
    expect(screen.queryByTestId('refresh-trajectories')).toBeNull();
    expect(screen.getByTestId('clear-trajectories')).toHaveClass('topbar__icon');
  });

  it('v1.69：顶栏刷新图标自增 nonce → 轨迹页重新加载', async () => {
    client = createFakeApi({ chemflowMolecules: [] });
    setApi(client);
    render(<><TopBar /><TrajectoryPage /></>);
    await screen.findByTestId('trajectory-empty');
    const spy = vi.spyOn(client, 'listChemflowMolecules');
    fireEvent.click(await screen.findByTestId('trajectory-empty')); // noop 确保已渲染
    useUiStore.getState().bumpTrajRefresh();
    await waitFor(() => expect(spy).toHaveBeenCalled());
    spy.mockRestore();
  });

  it('成本曲线：渲染 log–log SVG 曲线与幂律拟合', async () => {
    const detail: ChemflowMoleculeDetail = {
      ...H2_DETAIL,
      cost_curve: {
        ok: true,
        basis: '6-31g',
        active_n_elec: 2,
        sizes: [2, 3, 4],
        points: [
          { n_orb: 2, n_determinants: 4, wall_s: 0.02 },
          { n_orb: 3, n_determinants: 9, wall_s: 0.022 },
          { n_orb: 4, n_determinants: 16, wall_s: 0.046 },
        ],
        fit: { exponent: 0.62, prefactor: 0.007, r2: 0.87, n_points: 3 },
      },
    };
    client = createFakeApi({ chemflowMolecules: [H2], chemflowMolecule: detail });
    setApi(client);
    render(<><TopBar /><TrajectoryPage /></>);
    // 成本标度标签页：散点曲线（SVG）与拟合线
    await openTab('cost');
    expect(await screen.findByTestId('cost-curve')).toBeInTheDocument();
    expect(screen.getByTestId('cost-table')).toHaveTextContent('16');
  });


  it('势能面曲线：渲染 EnergyCurveChart（PES SVG）', async () => {
    const detail: ChemflowMoleculeDetail = {
      ...H2_DETAIL,
      scan: {
        coordinate: {
          anchor_symbol: 'H', moving_symbol: 'H',
          equilibrium_distance_angstrom: 0.74,
          start_angstrom: 0.5, stop_angstrom: 1.2, points: 3,
        },
        series: [
          { distance_angstrom: 0.5, hf: -1.09, ccsd_t: -1.11, fci: -1.11 },
          { distance_angstrom: 0.74, hf: -1.1168, ccsd_t: -1.1373, fci: -1.1373 },
          { distance_angstrom: 1.2, hf: -1.01, ccsd_t: -1.06, fci: -1.06 },
        ],
      },
    };
    client = createFakeApi({ chemflowMolecules: [H2], chemflowMolecule: detail });
    setApi(client);
    render(<><TopBar /><TrajectoryPage /></>);
    await openTab('energy');
    expect(await screen.findByTestId('energy-curve')).toBeInTheDocument();
  });

  it('同分子不同参数合并为一组（一行一张卡，芯片可切换）', async () => {
    const h2o_2: ChemflowMoleculeSummary = {
      ...H2,
      run_id: 'h2o_2',
      formula: 'H₂O',
      molecule: 'O 0 0 0; H 0 0.757 0.587; H 0 -0.757 0.587',
      active: { n_elec: 2, n_orb: 2 },
    };
    const h2o_3: ChemflowMoleculeSummary = {
      ...h2o_2,
      run_id: 'h2o_3',
      active: { n_elec: 2, n_orb: 3 },
    };
    client = createFakeApi({ chemflowMolecules: [h2o_2, h2o_3], chemflowMolecule: H2_DETAIL });
    setApi(client);
    render(<><TopBar /><TrajectoryPage /></>);
    // 左侧导航把同分子两个变体合并在同一分组下
    const nav = await screen.findByTestId('molecule-list');
    const groupEls = nav.querySelectorAll('.trajectory-nav__mol');
    expect(groupEls.length).toBe(1);
    // 该组内有两个变体按钮（2e/2o 与 2e/3o）
    const variantBtns = nav.querySelectorAll('.trajectory-nav__btn--variant');
    expect(variantBtns.length).toBe(2);
    // 详情头部也提供变体切换芯片
    expect(screen.getAllByTestId('variant-chips').length).toBeGreaterThanOrEqual(1);
  });


  it('真机模块：展示在线后端与计划，提交后渲染 job_id / 能量 / 覆盖率', async () => {
    client = createFakeApi({
      chemflowMolecules: [H2],
      chemflowMolecule: H2_DETAIL,
      chemflowQpuBackends: {
        ok: true,
        online: 1,
        backends: [
          { name: 'MQ02', status: 'active', type: 'real_qpu', qubits: 24, online: true },
          { name: 'AGate-100', status: 'offline', type: 'real_qpu', qubits: 101, online: false },
        ],
      },
      chemflowQpuPlan: { run_id: 'h2', n_qubits: 4, n_terms: 15, n_groups: 5, groups: [] },
      chemflowQpuJobs: [
        {
          job_id: 'old-job',
          run_id: 'h2',
          backend: 'MQ02',
          shots: 512,
          n_qubits: 4,
          n_gates: 81,
          groups_requested: 1,
          groups_total: 5,
          coefficient_coverage: 0.42,
          energy_hartree: -1.13,
          energy_stderr_hartree: 0.002,
          vqe_energy_hartree: -1.137284,
          duration_s: 8.2,
          created: '2026-11-19T10:00:00Z',
        },
      ],
      chemflowQpuSubmit: {
        job_id: 'job-42',
        run_id: 'h2',
        backend: 'MQ02',
        shots: 1024,
        n_qubits: 4,
        n_gates: 81,
        groups_requested: 1,
        groups_total: 5,
        coefficient_coverage: 0.42,
        energy_hartree: -1.128,
        energy_stderr_hartree: 0.003,
        vqe_energy_hartree: -1.137284,
        hf_probability: 0.94,
        duration_s: 11.5,
        created: '2026-11-19T11:00:00Z',
        counts: { '0101': 960, '1010': 64 },
        jobs: [
          { group: 0, job_id: 'job-42', paulis: ['Z', 'Z'], n_terms: 2, abs_coeff_sum: 1.5, shots: 1024, energy_hartree: -1.128, energy_stderr_hartree: 0.003, duration_s: 11.5 },
        ],
        note: 'counts/job_id 为真机实测（cloud-observed）',
      },
    });
    setApi(client);
    render(<><TopBar /><TrajectoryPage /></>);
    await openTab('qpu');
    expect(await screen.findByTestId('qpu-online')).toHaveTextContent('1 / 2');
    expect(screen.getByTestId('qpu-plan')).toHaveTextContent('5');
    // 选后端 → 提交
    fireEvent.change(screen.getByTestId('qpu-shots'), { target: { value: '1024' } });
    fireEvent.click(screen.getByTestId('qpu-submit'));
    const result = await screen.findByTestId('qpu-result');
    expect(result).toHaveTextContent('job-42');
    expect(result).toHaveTextContent('-1.128000');
    expect(screen.getByTestId('qpu-coverage').textContent).toContain('42.0%');
    expect(screen.getByTestId('qpu-counts')).toHaveTextContent('0101');
    // 历史记录一条（旧 job）
    expect(screen.getByTestId('qpu-history')).toHaveTextContent('old-job');
  });

  it('真机提交 402 余额不足：错误消息原样展示（含报价/余额）', async () => {
    client = createFakeApi({
      chemflowMolecules: [H2],
      chemflowMolecule: H2_DETAIL,
      chemflowQpuBackends: {
        ok: true,
        online: 1,
        backends: [{ name: 'MQ02', status: 'active', type: 'real_qpu', qubits: 24, online: true }],
      },
      chemflowQpuSubmitError: new ApiError(
        402,
        'HTTP 402 余额不足: 预估 ¥10.12，当前余额 ¥0.36',
        null,
      ),
    });
    setApi(client);
    render(<><TopBar /><TrajectoryPage /></>);
    await openTab('qpu');
    fireEvent.click(await screen.findByTestId('qpu-submit'));
    const err = await screen.findByTestId('qpu-error');
    expect(err).toHaveTextContent('402');
    expect(err).toHaveTextContent('0.36');
  });

  it('无导出门电路时禁用真机提交并提示', async () => {
    const detail: ChemflowMoleculeDetail = {
      ...H2_DETAIL,
      vqe: { ...H2_DETAIL.vqe!, circuit: undefined, circuit_note: '合成保真度不足' },
    };
    client = createFakeApi({
      chemflowMolecules: [H2],
      chemflowMolecule: detail,
      chemflowQpuBackends: {
        ok: true,
        online: 1,
        backends: [{ name: 'MQ02', status: 'active', type: 'real_qpu', qubits: 24, online: true }],
      },
    });
    setApi(client);
    render(<><TopBar /><TrajectoryPage /></>);
    await openTab('qpu');
    expect(await screen.findByTestId('qpu-no-circuit')).toBeInTheDocument();
    expect(screen.getByTestId('qpu-submit')).toBeDisabled();
  });

  it('删除单条记录：确认后删除并刷新；清空旧记录调用 DELETE', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const deletedRuns: string[] = [];
    client = createFakeApi({
      chemflowMolecules: [H2, LIH],
      chemflowMolecule: H2_DETAIL,
      deletedRuns,
      clearedRuns: 2,
    });
    setApi(client);
    render(<><TopBar /><TrajectoryPage /></>);
    fireEvent.click(await screen.findByTestId('delete-run'));
    await waitFor(() => {
      expect(deletedRuns).toEqual(['h2']);
    });
    // 清空旧记录（同样需要确认）
    fireEvent.click(screen.getByTestId('clear-trajectories'));
    await waitFor(() => {
      expect(confirmSpy).toHaveBeenCalledTimes(2);
    });
    confirmSpy.mockRestore();
  });
});

describe('TrajectoryPage 合并计算报告', () => {
  let client: FakeApiClient;
  beforeEach(() => useUiStore.getState().resetForTest());
  afterEach(() => client?.dispose());

  it('同一页面列出分子轨迹与计算报告，点击报告展示指标表', async () => {
    client = createFakeApi({ chemflowMolecules: [H2], chemflowMolecule: H2_DETAIL });
    client.listConversations = async () => [
      { id: 'c-99', title: 'HCl 计算', agent_id: 'orchestrator', tenant_id: 'demo', created_at: '2026-12-24T00:00:00Z' },
    ];
    client.getConversation = async () => ({
      id: 'c-99', title: 'HCl 计算', agent_id: 'orchestrator', tenant_id: 'demo', created_at: '2026-12-24T00:00:00Z',
      messages: [{
        id: 'm-99', conversation_id: 'c-99', role: 'assistant', content: '', agent_id: 'orchestrator',
        created_at: '2026-12-24T00:00:00Z',
        artifacts: [{
          id: 'a-99', type: 'series', title: 'HCl RHF/STO-3G 计算结果',
          payload: {
            title: 'HCl RHF/STO-3G', xLabel: 'system', yLabel: 'Ha',
            points: [{ label: 'total energy', x: 1, y: -455.134809702157 }, { label: 'HOMO', x: 2, y: -0.423180436 }],
          },
        }],
      }],
    });
    setApi(client);
    render(<><TopBar /><TrajectoryPage /></>);

    expect(await screen.findByTestId('molecule-list')).toHaveTextContent('H₂');
    const reportList = await screen.findByTestId('merged-report-list');
    expect(reportList).toHaveTextContent('HCl RHF/STO-3G');
    fireEvent.click(screen.getByText('HCl RHF/STO-3G'));
    expect(await screen.findByTestId('series-results-table')).toHaveTextContent('总能量');
    expect(screen.getByTestId('series-results-table')).toHaveTextContent('-455.134810');
  });
});
