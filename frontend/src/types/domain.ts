/**
 * domain.ts —— 领域模型 TypeScript 契约（逐字段对齐 docs/ARCHITECTURE.md §4–§7）。
 *
 * 约束：
 *  - 这些类型是后端 JSON 的镜像，字段名/可空性不得私自偏移；
 *  - 所有联合类型（role/status/kind）为封闭枚举；
 *  - Artifact.payload 保持 unknown：渲染侧必须防御式校验后使用。
 */

/** §4 AgentInfo */
export interface AgentInfo {
  id: string;
  name: string;
  description: string;
  capabilities: string[];
  model_ref: string;
  builtin: boolean;
}

/** §4 Conversation */
export interface Conversation {
  id: string;
  title: string;
  agent_id: string;
  tenant_id: string;
  created_at: string;
}

/** §4 Message.role */
export type MessageRole = 'user' | 'assistant';

/** v1.18：assistant 消息按发生顺序排列的「思考 / 工具调用」步骤。 */
export interface MessageStep {
  kind: 'reasoning' | 'tool';
  /** kind=reasoning 的思考全文 */
  content?: string;
  /** kind=tool 的工具名 */
  tool?: string;
  /** kind=tool 的参数（原始 JSON 字符串） */
  arguments?: string;
  /** kind=tool 的执行结果（截断） */
  result?: string;
  /** kind=tool 的执行状态：running | completed */
  status?: string;
  /** 产生该步骤的 agent id（主运行或 dispatch 子专家） */
  agent?: string;
}

/** §4 Message（artifacts 仅 assistant 消息通常携带，但契约上两角色均可能有）。
 * v1.1：reasoning 承载思考过程全文（可为空串）；TS 侧可选以容错旧数据/畸形包。 */
export interface Message {
  id: string;
  conversation_id: string;
  role: MessageRole;
  content: string;
  /** v1.1：思考过程全文（后端契约必有该键；缺省按 '' 降级） */
  reasoning?: string;
  agent_id: string;
  artifacts: Artifact[];
  /** §5.2 v1.3：附件条（可选，缺省 []；用户消息内嵌附件条渲染复用） */
  attachments?: AttachmentMeta[];
  /** v1.18：按时间顺序的思考/工具调用步骤（缺省 []，旧数据容错） */
  steps?: MessageStep[];
  /** v1.19：assistant 消息状态——running=运行中占位（202），completed=已完成落库 */
  status?: 'running' | 'completed' | string;
  created_at: string;
}

/** §4 ThinkingLevel（v1.1）——思考程度归一化枚举。 */
export type ThinkingLevel = 'off' | 'low' | 'high' | 'max';

/** §5.2 v1.3 AttachmentMeta —— 附件元数据（上传响应与 Message.attachments 共用）。 */
export type AttachmentKind = 'image' | 'text' | 'file';
export interface AttachmentMeta {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: AttachmentKind;
}

/** 合法思考程度清单（UI 选择器与校验共用；顺序即展示顺序）。 */
export const THINKING_LEVELS: readonly ThinkingLevel[] = [
  'off',
  'low',
  'high',
  'max',
];

/** 防御式解析：未知值降级为 'high'（契约缺省值）。 */
export function parseThinkingLevel(raw: unknown): ThinkingLevel {
  return raw === 'off' || raw === 'low' || raw === 'max' ? raw : 'high';
}

/** §5 v1.1 ModelChannel —— 管理平台渠道池条目（GET /admin/models 返回形状，密钥脱敏）。 */
export interface ModelChannel {
  ref: string;
  provider: 'openai' | 'anthropic' | 'mock';
  model: string;
  base_url: string;
  /** 密钥来源二选一：环境变量名 / 本地内联（GET 只报 has_api_key，不回明文） */
  api_key_env: string;
  /** env 已解析到非空值，或本地文件内联了密钥 */
  has_api_key: boolean;
  default_thinking: ThinkingLevel;
  timeout_seconds: number;
}

/** §5 v1.1 ModelChannelInput —— PUT /admin/models/{ref} 请求体。 */
export interface ModelChannelInput {
  ref: string;
  provider: 'openai' | 'anthropic' | 'mock';
  model: string;
  base_url: string;
  api_key_env: string;
  default_thinking: ThinkingLevel;
  timeout_seconds: number;
  /** 只写入不回显的明文密钥（落 config.local.toml，gitignored） */
  api_key_inline?: string;
}

/** §5 v1.1 ModelChannelList —— GET /admin/models 响应信封。 */
export interface ModelChannelList {
  models: ModelChannel[];
}

/** §8 v1.1 PluginInfo —— 已注册插件（builtin 与 installed，含 broken 原因）。 */
export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  enabled: boolean;
  source: 'builtin' | 'installed';
  /** 非空 = 插件加载失败被注册为 broken（不拖垮平台） */
  broken_reason: string | null;
  /** §8 v1.3：插件能力标签（设置页插件卡展示；缺省降级隐藏） */
  capabilities?: string[];
  /** §8 v1.3：绑定的模型渠道 ref（缺省降级隐藏） */
  model_ref?: string;
}

/** GET /admin/plugins 响应信封。 */
export interface PluginList {
  plugins: PluginInfo[];
}

/** POST /admin/plugins/install 请求体。 */
export interface InstallPluginRequest {
  source_path: string;
}

/** §6 Artifact 统一信封；type 开放（未知类型必须降级为 JSON 卡片） */
export interface Artifact {
  id: string;
  type: string;
  title: string;
  payload: unknown;
}

/** §6 circuit 载荷（v1.5：operation 增 params 角度数组） */
export interface CircuitOperation {
  id: string;
  gate: string;
  targets: number[];
  controls?: number[];
  /** v1.5：旋转门角度（RX/RY/RZ/RZZ 为 [θ] 有限值；缺省/畸形由渲染层退化为门名） */
  params?: number[];
  /** 旧模型输出兼容：theta 角度字段（归一化后同步到 params） */
  theta?: number;
}
export interface CircuitPayload {
  qubits: number;
  operations: CircuitOperation[];
}

/** §6 counts 载荷（不变量：sum(counts)==shots；键长==qubits） */
export interface CountsPayload {
  shots: number;
  qubits: number;
  counts: Record<string, number>;
}

/** §6 waveform 载荷 */
export interface WaveformChannel {
  label: string;
  samples: number[];
}
export interface WaveformPayload {
  sample_rate_ns: number;
  unit: string;
  channels: WaveformChannel[];
}

/** §4 Task/Step 状态机 */
export type TaskStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

/** §4 Step.kind：quantum=violet / classical=info / agent=warning（design.md §2） */
export type StepKind = 'quantum' | 'classical' | 'agent';

export interface Step {
  id: string;
  name: string;
  kind: StepKind;
  status: TaskStatus;
  /** 分配到的硬件节点；未调度为 null */
  node_id: string | null;
  depends_on: string[];
  started_at: string | null;
  finished_at: string | null;
  /** §4 v1.3：实测墙钟时长（perf_counter 差，ms）；未完成/不可得为 null */
  duration_ms?: number | null;
  /** §4 v1.3：实测峰值内存（tracemalloc，MB）；不可得为 null（UI 显示 "—"） */
  peak_memory_mb?: number | null;
  /** §4 v1.3：该步展开的子任务 id（嵌套 DAG 下钻入口）；无则 null */
  subtask_id?: string | null;
  /** §4 v1.4：quantum 步可携带线路（§6 CircuitPayload 同构）；无则 null */
  circuit?: CircuitPayload | null;
  /** §4 v1.4：云端任务 id（logicalcloud 模式）；无则 null */
  cloud_job_id?: string | null;
  /** §4 v1.4：排队位置（int|null；排队期间经 task.updated 持续更新） */
  queue_position?: number | null;
  detail: string;
  error: string | null;
}

/** Task 内公开的 GPU 凭据等待项（不含账号或密码）。 */
export interface GpuCredentialPending {
  step_id: string;
  node_id: string;
  node_name: string;
  reason: string;
}

export interface Task {
  id: string;
  conversation_id: string;
  tenant_id: string;
  name: string;
  status: TaskStatus;
  steps: Step[];
  /** GPU 步等待账号/密码；页面重载后据此恢复凭据弹窗。 */
  gpu_credential_pending?: GpuCredentialPending[];
  created_at: string;
}

/** §4 HardwareNode / Allocation */
export type NodeKind = 'gpu' | 'qpu' | 'cpu';
export type NodeStatus = 'online' | 'offline';

export interface Allocation {
  task_id: string;
  step_id: string;
  agent_id: string;
  leased_at: string;
}

/** §4 v1.2 QPU metrics：拓扑结构 + 逐比特/逐耦合器保真度。
 * v1.4：logicalcloud 真机**不提供** T1/T2/保真度——字段改为可选，
 * 前端按"平台未提供"降级（坐标点渲染，见 QpuTopologyCanvas）。 */
export interface QubitInfo {
  /** id = row*cols + col（grid 布局一一对应） */
  id: number;
  /** 物理坐标（芯片布局列/行，v1.8：云端 qubit_coordinates 镜像；缺省走 grid 摆放） */
  x?: number;
  y?: number;
  /** 相干时间 T1（µs，> 0）；云端真机缺省 */
  t1_us?: number;
  /** 相干时间 T2（µs，> 0 且 ≤ 2*t1_us）；云端真机缺省 */
  t2_us?: number;
  /** 读出保真度 ∈ (0,1]；云端真机缺省 */
  readout_fidelity?: number;
  /** 单比特门保真度 ∈ (0,1]；云端真机缺省 */
  sq_fidelity?: number;
}

export interface Coupler {
  /** 网格相邻 qubit 对端点 ∈ [0, qubits_count) */
  a: number;
  b: number;
  /** 双比特门保真度 ∈ (0,1]；云端真机缺省 */
  tq_fidelity?: number;
}

export interface QpuTopology {
  layout: string;
  rows: number;
  cols: number;
  qubits: QubitInfo[];
  couplers: Coupler[];
  /** v1.4：云端拓扑的比特坐标（无 couplers/保真度时按此摆放坐标点）。
   * 索引对应 qubit id（logicalcloud topology.qubit_coordinates 镜像）。 */
  qubit_coordinates?: Array<[number, number]>;
}

export interface QpuMetrics {
  qubits_count: number;
  topology: QpuTopology;
}

/** §4 v1.2 CPU metrics：经典节点性能监控。 */
export interface CpuMetrics {
  cpu_cores: number;
  cpu_usage: number;
  memory_total_gb: number;
  memory_used_gb: number;
}

/** §4 v1.2 GPU metrics：显存与利用率（utilization 字段沿用为总利用率）。 */
export interface GpuMetrics {
  vram_total_gb: number;
  vram_used_gb: number;
}

/** metrics 按 kind 三形状可选（旧后端/畸形缺省 → 前端逐行降级隐藏）。 */
export type NodeMetrics = QpuMetrics | CpuMetrics | GpuMetrics;

export interface HardwareNode {
  id: string;
  kind: NodeKind;
  name: string;
  model: string;
  /** v1.10 所属服务器/主机分组（前端按服务器归组 GPU/CPU 节点）；缺省按 kind 派生。 */
  host?: string | null;
  /** v1.12 私有节点归属租户（null/缺省 = 全局共享节点）。 */
  owner?: string | null;
  status: NodeStatus;
  /** ∈ [0,1] */
  utilization: number;
  capacity: number;
  /** §4 v1.2：监控数据（按 kind 形状不同；可缺省，前端降级） */
  metrics?: NodeMetrics;
  allocations: Allocation[];
}

/** v1.12 租户私有节点（普通用户自带服务器；GET/PUT/DELETE /me/hardware/nodes）。 */
export interface MyNode {
  ref: string;
  node_ref: string;
  kind: 'gpu' | 'cpu';
  name: string;
  model: string;
  capacity: number;
  status: NodeStatus;
  host?: string | null;
  ssh_key?: string | null;
  has_ssh_key: boolean;
  exec_url?: string | null;
  utilization: number;
  allocations: Allocation[];
  metrics?: NodeMetrics;
}

/** v1.12 私有节点请求体。 */
export interface MyNodeInput {
  kind: 'gpu' | 'cpu';
  name: string;
  model: string;
  capacity: number;
  status?: NodeStatus;
  host?: string | null;
  ssh_key?: string | null;
  exec_url?: string | null;
  vram_total_gb?: number | null;
  cpu_cores?: number | null;
  memory_total_gb?: number | null;
}

/** v1.11 租户私有渠道（普通用户自建 API Key；GET/PUT/DELETE /me/models）。 */
export interface MyChannel {
  ref: string;
  /** 内部命名空间 ref（消息 model_ref 用它）：user:<tenant>:<ref>。 */
  model_ref: string;
  provider: string;
  model: string;
  base_url: string | null;
  api_key_env: string | null;
  has_api_key: boolean;
  default_thinking: string;
  timeout_seconds: number;
}

/** v1.11 私有渠道请求体（api_key_inline 只写不回显；留空=不修改）。 */
export interface MyChannelInput {
  provider: 'openai' | 'anthropic';
  model: string;
  base_url: string;
  api_key_env?: string | null;
  api_key_inline?: string | null;
  default_thinking?: string;
  timeout_seconds?: number;
}

/** v1.10 管理端计算节点视图（含 host/ssh_key 管理字段；GET /admin/hardware/nodes）。 */
export interface HardwareNodeAdmin {
  id: string;
  kind: NodeKind;
  name: string;
  model: string;
  capacity: number;
  status: NodeStatus;
  host?: string | null;
  /** secrets/ssh 下的密钥文件名（非私钥本体）；可空。 */
  ssh_key?: string | null;
  has_ssh_key: boolean;
  exec_url?: string | null;
  utilization: number;
  allocations: Allocation[];
  metrics?: NodeMetrics;
  /** 基底 config.toml 定义（不可删除，只能覆盖编辑）。 */
  is_base: boolean;
}

/** v1.10 新增/编辑计算节点请求体（仅 gpu/cpu）。 */
export interface HardwareNodeAdminInput {
  kind: 'gpu' | 'cpu';
  name: string;
  model: string;
  capacity: number;
  status?: NodeStatus;
  host?: string | null;
  ssh_key?: string | null;
  exec_url?: string | null;
  vram_total_gb?: number | null;
  cpu_cores?: number | null;
  memory_total_gb?: number | null;
}

/** §4 v1.2 租户角色：admin 可见管理分区（渠道/插件），user 隐藏（强制力在后端 403）。 */
export type TenantRole = 'user' | 'admin';

/** GET /api/v1/tenants/me —— 租户信息 + 用量/配额（字段名对齐后端 usage_snapshot） */
export interface TenantInfo {
  id: string;
  name: string;
  enabled: boolean;
  /** §4 v1.2：角色决定管理分界线；旧后端缺省按 user 降级（仅 UX 可见性） */
  role?: TenantRole;
  usage: {
    active_tasks: number;
    messages_today: number;
  };
  quota: {
    max_concurrent_tasks: number;
    max_messages_per_day: number;
  };
}

/** 注册用户公开信息（GET /auth/me；绝不包含密码/令牌摘要）。 */
export interface AuthUser {
  id: string;
  username: string;
  /** 邮箱登录账号的邮箱（历史纯用户名账号为 null）。 */
  email?: string | null;
  display_name: string;
}

/** 注册/登录响应：token 只在本次响应返回，前端持久化到 localStorage。 */
export interface AuthSession {
  token: string;
  expires_at: string;
  user: AuthUser;
}

/** 防御式解析：未知/缺失角色降级为 user（最保守可见性）。 */
export function parseTenantRole(raw: unknown): TenantRole {
  return raw === 'admin' ? 'admin' : 'user';
}

/** POST /api/v1/conversations/{cid}/messages 请求体（v1.1：model_ref/thinking_level 可选覆盖；v1.3：attachment_ids）。 */
export interface SendMessageRequest {
  content: string;
  model_ref?: string;
  thinking_level?: ThinkingLevel;
  /** §5.2 v1.3：随消息发送的附件 id（未知/跨会话 id → 422） */
  attachment_ids?: string[];
}

/** POST /api/v1/conversations/{cid}/messages 的 202 响应 */
export interface SendMessageAck {
  message_id: string;
  run_id: string;
}

/** 会话详情 = Conversation + messages（GET /conversations/{cid}） */
export interface ConversationDetail extends Conversation {
  messages: Message[];
}

/** GET /api/v1/models 条目（v1.3 选择器列表：任意角色可读，不含管理细节） */
export interface ModelSummary {
  ref: string;
  /** 展示名（租户私有渠道的短名）；缺省用 ref。 */
  label?: string | null;
  provider: string;
  model: string;
  default_thinking: string;
  has_api_key: boolean;
}

/** GET /api/v1/hardware 响应 */
export interface HardwareResponse {
  nodes: HardwareNode[];
}

/** GET /api/v1/chemflow/skills —— 可执行 ChemFlow 技能目录。 */
export interface ChemflowSkill {
  id: string;
  name: string;
  description: string;
}

export interface ChemflowSkillList {
  skills: ChemflowSkill[];
  qpu_available: boolean;
}

/** 势能面扫描单点（能量-反应坐标）。 */
export interface ChemflowScanPoint {
  distance_angstrom: number;
  hf: number | null;
  ccsd_t?: number | null;
  fci: number | null;
  error?: string;
}

/** 某一步（VQE / PES 扫描）真实执行的计算节点信息。 */
export interface ChemflowCompute {
  node?: string;
  host?: string;
  cpu_count?: number | null;
  duration_s?: number | null;
  fallback?: boolean;
}

/** 势能面扫描（分子轨迹曲线）。 */
export interface ChemflowScan {
  coordinate?: {
    anchor_index?: number;
    moving_index?: number;
    anchor_symbol?: string;
    moving_symbol?: string;
    equilibrium_distance_angstrom?: number;
    start_angstrom?: number;
    stop_angstrom?: number;
    points?: number;
  };
  series?: ChemflowScanPoint[];
  /** PES 扫描实际在哪个计算节点执行（如 gpu-a100-0 / cpu-local）。 */
  compute?: ChemflowCompute | null;
}

/** GET /api/v1/chemflow/trajectories —— 运行摘要（按租户，最新在前）。 */
export interface ChemflowTrajectorySummary {
  run_id: string;
  tenant_id: string;
  skill_id: string;
  molecule: string;
  /** 可读化学式（如 "H₂O"）；后端从坐标串生成。 */
  formula?: string;
  charge?: number;
  spin?: number;
  basis?: string;
  sampler?: string;
  backend?: string | null;
  shots?: number;
  status: TaskStatus;
  created: string;
  finished?: string;
  trajectory_path?: string;
  step_count?: number;
  job_id?: string | null;
  measured_energy_hartree?: number | null;
  hf_state_probability?: number | null;
  delta_vs_hf_hartree?: number | null;
  energies_hartree?: Record<string, number | null> | null;
  compute?: {
    node_id?: string;
    device?: string | null;
    backend?: string | null;
    execution?: Record<string, unknown> | null;
  } | null;
  /** 势能面扫描曲线（分子轨迹）。 */
  scan?: ChemflowScan | null;
  error?: string | null;
  /** 少量键内联；键多时后端用 {_truncated, n_keys} 占位 */
  counts?: Record<string, number | string | boolean> | null;
}

/** 单条运行轨迹步骤（后端 JSONL 一行；字段随 step 变化）。 */
export interface ChemflowTrajectoryEntry {
  seq: number;
  ts: string;
  step: string;
  status: 'ok' | 'failed' | 'info' | string;
  [key: string]: unknown;
}

/** GET /api/v1/chemflow/trajectories/{run_id} —— 摘要 + 完整轨迹。 */
export interface ChemflowTrajectoryDetail {
  summary: ChemflowTrajectorySummary;
  trajectory: ChemflowTrajectoryEntry[];
}

/** 原生 ChemFlow 流水线单条结果（GET /chemflow/molecules/{run_id}）。 */
export interface ChemflowMoleculeResult {
  node: string;
  value_hartree: number | null;
  relation?: string | null;
  evidence?: string | null;
  gate_verdict?: string | null;
  backend_kind?: string | null;
  sim_shots?: number | null;
  wall_s?: number | null;
}

/** 原生流水线角色阶段（planner/orchestrator/designer/critic/analyst）。 */
export interface ChemflowRoleStep {
  role: string;
  role_label?: string;
  state: string;
  state_label?: string;
  decision_keys?: string[];
  tool_calls?: number;
}

/** 真·量子线路：UCCSD-VQE 变分优化结果（含收敛历史）。 */
export interface ChemflowVqe {
  ok: boolean;
  error?: string;
  ansatz?: string;
  n_qubits?: number;
  n_determinants?: number;
  n_params?: number;
  hf_energy?: number;
  vqe_energy?: number;
  fci_energy?: number;
  correlation_recovered?: number | null;
  iterations?: number;
  converged?: boolean;
  energy_history?: number[];
  method_note?: string;
  circuit_note?: string;
  /** 导出线路类型：uccsd-ansatz（被优化的拟设本体）/ state-prep（收敛态编译）/ none。 */
  circuit_kind?: string | null;
  /** UCCSD 拟设每个生成元的优化角度 θ（与线路里的旋转角一一对应）。 */
  ansatz_parameters?: Array<{ name: string; theta: number }>;
  /** UCCSD-VQE 生成的量子线路门数（供展示/评估规模）。 */
  n_gates?: number;
  /** 生成的 UCCSD 门电路（qubits + operations），供 CircuitCanvas 渲染。 */
  circuit?: { qubits?: number; operations?: Array<Record<string, unknown>> } | null;
  /** 抗噪「最小等价」线路（保真度 1.0、两比特门最少）及其说明。 */
  circuit_min?: { qubits?: number; operations?: Array<Record<string, unknown>> } | null;
  circuit_min_note?: string | null;
  circuit_min_gates?: number | null;
  /** 高压缩抗噪线路（态保真度 ≥0.99、两比特门最少）及其说明——真机默认用它。 */
  circuit_lean?: { qubits?: number; operations?: Array<Record<string, unknown>> } | null;
  circuit_lean_note?: string | null;
  circuit_lean_gates?: number | null;
  /** 所有候选线路的指标（两比特门/门数/深度/保真度/能量），按两比特门升序。 */
  circuit_metrics?: Array<{
    tag: string;
    gates: number;
    two_qubit: number;
    depth: number;
    fidelity: number;
    energy_hartree?: number | null;
    delta_energy_hartree?: number | null;
  }>;
  sampling?: ChemflowVqeSampling | null;
  /**
   * 各电路变体（ansatz/min/lean）**各自**的有限 shots 采样结果。
   * 电路不同 → 制备态不同 → 实测能量/分布不同；指纹相同者复用（见 reused_from）。
   */
  sampling_variants?: Record<string, ChemflowVariantSampling> | null;
  /** VQE 变分优化实际在哪个计算节点执行。 */
  compute?: ChemflowCompute | null;
}

/** 单条电路变体的有限 shots 采样精简结果（按线路各自演化，非共用）。 */
export interface ChemflowVariantSampling {
  variant: string;
  ok: boolean;
  error?: string;
  gate_count?: number | null;
  node_id?: string | null;
  device?: string | null;
  shots?: number | null;
  measured_energy_hartree?: number | null;
  energy_stderr_hartree?: number | null;
  hf_state_probability?: number | null;
  delta_vs_vqe?: number | null;
  /** 与另一条线路逐门相同而复用其结果时，指向被复用的变体 key。 */
  reused_from?: string | null;
}

/** 导出 UCCSD 门电路在 GPU 上有限 shots 采样的结果（Pauli 分解，含非对角项）。 */
export interface ChemflowVqeSampling {
  ok: boolean;
  error?: string;
  estimator?: string | null;
  device?: string | null;
  backend?: string | null;
  node_id?: string | null;
  shots?: number | null;
  shots_total?: number | null;
  n_terms?: number | null;
  n_groups?: number | null;
  duration_ms?: number | null;
  gate_count?: number | null;
  counts_keys?: number | null;
  measured_energy_hartree?: number | null;
  energy_stderr_hartree?: number | null;
  correlation_energy_hartree?: number | null;
  sampled_correlation_energy_hartree?: number | null;
  sampled_correlation_recovered?: number | null;
  hf_state_probability?: number | null;
  delta_vs_vqe?: number | null;
  top_determinants?: Array<{
    bitstring: string;
    count: number;
    probability: number;
    diagonal_energy_hartree: number;
  }>;
}

/** ≥3 个活性空间尺寸的实测成本点（n_orb → 问题规模 / 墙钟 / CPU）。 */
export interface ChemflowCostPoint {
  n_orb: number;
  n_qubits?: number | null;
  n_determinants?: number | null;
  n_params?: number | null;
  iterations?: number | null;
  vqe_energy?: number | null;
  wall_s?: number | null;
  cpu_s?: number | null;
  error?: string | null;
}

/** 规模–成本幂律拟合 cost ≈ a·(n_determinants)^b。 */
export interface ChemflowCostFit {
  exponent: number;
  prefactor: number;
  r2: number;
  n_points: number;
}

/** 成本曲线（skill_driver cost_scan 结果）。 */
export interface ChemflowCostCurve {
  ok: boolean;
  error?: string;
  basis?: string;
  active_n_elec?: number;
  sizes?: number[];
  points?: ChemflowCostPoint[];
  fit?: ChemflowCostFit | null;
  model?: string;
  note?: string | null;
  total_orbitals?: number | null;
  /** 成本扫描实际在哪个计算节点实测墙钟。 */
  compute?: ChemflowCompute | null;
}

/** GET /chemflow/molecules —— 分子运行摘要（按租户，最新在前）。 */
export interface ChemflowMoleculeSummary {
  run_id: string;
  tenant_id: string;
  molecule: string;
  formula?: string;
  charge?: number;
  basis?: string;
  active?: { n_elec?: number; n_orb?: number };
  decision?: string | null;
  reason?: string | null;
  candidate?: string | null;
  spent?: Record<string, number> | null;
  limits?: Record<string, number> | null;
  created?: string;
  duration_s?: number;
  results?: ChemflowMoleculeResult[];
  vqe?: ChemflowVqe | null;
  /** 列表响应也内联 PES 扫描与成本曲线（仅详情才含 vqe.circuit）。 */
  scan?: ChemflowScan | null;
  cost_curve?: ChemflowCostCurve | null;
}

/** GET /chemflow/molecules/{run_id} —— 摘要 + 结果 + 角色阶段 + 报告。 */
export interface ChemflowMoleculeDetail extends ChemflowMoleculeSummary {
  results: ChemflowMoleculeResult[];
  roles: ChemflowRoleStep[];
  report: string;
  active_provenance?: string;
  cost_curve?: ChemflowCostCurve | null;
  scan?: ChemflowScan | null;
}

/** —— ChemFlow 真机（logicalcloud QPU）运行模块 —— */

/** 云端 QPU 后端（`GET /chemflow/qpu/backends`，cloud-observed）。 */
export interface ChemflowQpuBackend {
  name: string;
  status: string;
  type?: string | null;
  qubits?: number | null;
  chip_architecture?: string | null;
  /** status ∈ {active, online, idle} 时为 true（与后端同一判据）。 */
  online: boolean;
}

export interface ChemflowQpuBackendList {
  ok: boolean;
  backends: ChemflowQpuBackend[];
  online: number;
  error?: string | null;
}

/** 单个测量组（每组一次真机 job）。 */
export interface ChemflowQpuCompile {
  physical_qubits: number[];
  swaps: number;
  two_qubit_gates: number;
  transpiled_depth: number;
  estimated_fidelity: number;
}

export interface ChemflowQpuJobGroup {
  group: number;
  job_id?: string | null;
  /** 路由编译报告（lqmap）；直构回退时为 null。 */
  compile?: ChemflowQpuCompile | null;
  paulis?: string[];
  n_terms: number;
  abs_coeff_sum: number;
  shots: number;
  energy_hartree: number;
  energy_stderr_hartree: number;
  duration_s: number;
}

/** 实测计数里的一个计算基态。 */
export interface ChemflowQpuDeterminant {
  bitstring: string;
  count: number;
  probability: number;
  occupation: number[];
}

/** 真机测量分组计划（`GET /chemflow/qpu/plan/{run_id}`）。 */
export interface ChemflowQpuPlanGroup {
  sig: number;
  paulis: string[];
  abs_coeff_sum: number;
  n_terms: number;
}

export interface ChemflowQpuPlan {
  run_id: string;
  n_qubits: number;
  n_terms: number;
  n_groups: number;
  groups: ChemflowQpuPlanGroup[];
  note?: string | null;
}

/** 一次真机运行记录（`POST/GET /chemflow/qpu/jobs`）。 */
export interface ChemflowQpuJob {
  job_id: string;
  run_id?: string;
  molecule?: string;
  formula?: string | null;
  backend: string;
  shots: number;
  n_qubits: number;
  n_gates: number;
  groups_requested: number;
  groups_total: number;
  /** 已提交测量组的 Σ|c_P| 覆盖率（1 = 完整哈密顿量）。 */
  coefficient_coverage: number;
  energy_hartree: number | null;
  energy_stderr_hartree: number | null;
  vqe_energy_hartree?: number | null;
  fci_energy_hartree?: number | null;
  hf_energy_hartree?: number | null;
  hf_probability?: number | null;
  /** 反向比特序下的 HF 占比（审计用：两者差异大 = 结果已被噪声主导）。 */
  hf_probability_alt?: number | null;
  bit_order?: string;
  bit_order_basis?: string;
  top_determinants?: ChemflowQpuDeterminant[];
  jobs?: ChemflowQpuJobGroup[];
  counts?: Record<string, number> | null;
  duration_s: number;
  created: string;
  source?: string;
  note?: string | null;
  /** 上真机的线路来源：lean=高压缩抗噪（默认）/ min=最小等价 / ansatz=拟设本体。 */
  circuit_source?: string | null;
  circuit_source_note?: string | null;
  /** 该线路的两比特门数（噪声主因）与拟设本体的门数（对比用）。 */
  n_two_qubit_gates?: number | null;
  gates_ansatz?: number | null;
  /** 线路内容指纹：同一指纹=同一条电路，可复用同一条运行记录。 */
  circuit_fingerprint?: string | null;
  /** true = 本次提交复用了历史运行记录（未重复打真机）。 */
  reused?: boolean;
  reused_from?: string | null;
}

/** v1.13 积分（点数）定价表（GET /me/credits · pricing 字段）。 */
export interface CreditsPricing {
  currency: string;
  initial_balance: number;
  /** 全局积分使用倍率（1 = 原价；0 = 暂停扣费）。 */
  multiplier: number;
  /** 配置中的基价（未乘倍率），供管理员核对。 */
  base_points_per_1k_tokens: number;
  base_points_per_cpu_second: number;
  base_points_per_gpu_second: number;
  base_points_per_qpu_shot: number;
  base_min_qpu_charge: number;
  /** 已乘全局倍率的实际生效单价（账单按此计算）。 */
  points_per_1k_tokens: number;
  points_per_cpu_second: number;
  points_per_gpu_second: number;
  points_per_qpu_shot: number;
  min_qpu_charge: number;
  chars_per_token: number;
  token_source: string;
  /** 各对话模型（model_ref）独立倍率；未列出的模型按 1×。 */
  model_multipliers: Record<string, number>;
  /** 各模型已叠加全局倍率的对话单价（积分 / 1k tokens）。 */
  model_points_per_1k_tokens: Record<string, number>;
}

/** 一条积分账目（charge=消费 / topup=充值）。 */
export interface CreditEntry {
  id: string;
  ts: string;
  kind: 'chat' | 'compute' | 'task' | 'qpu' | 'topup' | string;
  amount: number;
  balance_after: number;
  detail?: Record<string, unknown>;
}

/** GET /api/v1/me/credits —— 当前租户积分余额 + 定价 + 账本。 */
export interface MyCredits {
  tenant_id: string;
  balance: number;
  enabled: boolean;
  pricing: CreditsPricing;
  ledger: CreditEntry[];
}

/** GET /api/v1/admin/credits —— 全部租户余额总览（admin）。 */
export interface AdminCredits {
  pricing: CreditsPricing;
  tenants: Array<{
    tenant_id: string;
    name: string;
    role: TenantRole;
    enabled: boolean;
    balance: number;
  }>;
}
