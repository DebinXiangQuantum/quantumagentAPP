/**
 * events.ts —— SSE 事件契约（docs/ARCHITECTURE.md §7）。
 *
 * 说明：
 *  - 传输层为 EventSource；本文件只定义事件名与 data 载荷形状；
 *  - 会话流事件按 seq 单调递增，客户端 `?after=<eventId>` 断线续传；
 *  - 全局流（/api/v1/events）为 task.updated / hardware.updated /
 *    gpu.credential_required / error。
 */

export interface MessageDeltaData {
  conversation_id: string;
  message_id: string;
  delta: string;
  seq: number;
}

/** §7 v1.1：思考过程增量（先于正文 delta 到达；seq 与 delta 同源单调）。 */
export interface MessageReasoningData {
  conversation_id: string;
  message_id: string;
  delta: string;
  seq: number;
}

/** v1.18：message.step —— 按序的思考/工具调用步骤增量（step 全量 upsert / delta 追加）。 */
export interface MessageStepData {
  conversation_id: string;
  message_id: string;
  index: number;
  step?: import('./domain').MessageStep;
  delta?: string;
  seq: number;
}

export interface MessageCompletedData {
  conversation_id: string;
  message_id: string;
  /** 助手回复全文；断线导致增量缺失时由前端用作兜底。 */
  content?: string;
  artifacts: import('./domain').Artifact[];
  /** v1.1：思考全文（可为空串；畸形缺省按 '' 降级） */
  reasoning?: string;
  /** v1.18：按时间顺序的思考/工具调用步骤 */
  steps?: import('./domain').MessageStep[];
}

export interface TaskUpdatedData {
  task_id: string;
  status: import('./domain').TaskStatus;
  steps: import('./domain').Step[];
}

export interface HardwareUpdatedData {
  nodes: import('./domain').HardwareNode[];
}

/** GPU 代码步实际要连接计算节点时触发；前端弹出一次性凭据输入框。 */
export interface GpuCredentialRequiredData {
  task_id: string;
  step_id: string;
  node_id: string;
  node_name: string;
  reason: string;
}

export interface ErrorEventData {
  code: string;
  message: string;
}

/** §7 v1.4：dispatch_agent 子运行全程实时外显的 phase 枚举。 */
export type AgentActivityPhase =
  | 'dispatch_started'
  | 'reasoning_delta'
  | 'text_delta'
  | 'tool_call'
  | 'dispatch_completed';

/**
 * §7 v1.4 agent.activity —— 子 Agent 运行事件（专家工作区渐进块驱动源）。
 * delta 仅 reasoning_delta/text_phase 携带；tool 仅 tool_call 携带。
 */
export interface AgentActivityToolCall {
  name: string;
  arguments?: string;
}
export interface AgentActivityData {
  conversation_id: string;
  message_id: string;
  agent_id: string;
  phase: AgentActivityPhase;
  delta?: string;
  /** 后端实际形状：{name, arguments}；兼容字符串（旧数据/畸形） */
  tool?: AgentActivityToolCall | string;
  seq: number;
}

/** §7 v1.4 artifact.created —— emit_artifact 产生即推送（前端流式插卡）。 */
export interface ArtifactCreatedData {
  conversation_id: string;
  message_id: string;
  artifact: import('./domain').Artifact;
}

/** v1.17 studio.inject —— Agent 把结构/QCL 内容推送到前端分子画板。 */
export interface StudioInjectData {
  conversation_id: string;
  message_id: string;
  format: 'qcl' | 'molfile' | 'sdf' | 'xyz' | 'mol2' | 'pdb';
  content: string;
  label?: string | null;
}

/** v1.20 confirmation.requested —— Agent 的确认闸门（停下来等用户「确认 / 取消」）。 */
export interface ConfirmationRequestedData {
  conversation_id: string;
  message_id: string;
  confirmation_id: string;
  question: string;
  /** 可选方案摘要（分子/方法/基组/节点等要点） */
  summary?: string;
  /** 超时未答按取消处理的秒数（unix 时间参考，仅提示用） */
  expires_in_seconds?: number;
}

/** v1.20 confirmation.resolved —— 确认已有结果（含超时 timeout）。 */
export interface ConfirmationResolvedData {
  conversation_id: string;
  message_id: string;
  confirmation_id: string;
  decision: 'confirm' | 'cancel' | 'timeout' | string;
}

/** 会话流事件（event name → data） */
export type ConversationStreamEvent =
  | { event: 'message.delta'; data: MessageDeltaData }
  | { event: 'message.reasoning'; data: MessageReasoningData }
  | { event: 'message.step'; data: MessageStepData }
  | { event: 'message.completed'; data: MessageCompletedData }
  | { event: 'agent.activity'; data: AgentActivityData }
  | { event: 'artifact.created'; data: ArtifactCreatedData }
  | { event: 'studio.inject'; data: StudioInjectData }
  | { event: 'confirmation.requested'; data: ConfirmationRequestedData }
  | { event: 'confirmation.resolved'; data: ConfirmationResolvedData }
  // 会话流也会收到本会话的 task.updated（bus.matches）——用于任务卡片实时刷新
  | { event: 'task.updated'; data: TaskUpdatedData }
  | { event: 'error'; data: ErrorEventData };

/** 全局流事件 */
export type GlobalStreamEvent =
  | { event: 'task.updated'; data: TaskUpdatedData }
  | { event: 'hardware.updated'; data: HardwareUpdatedData }
  | { event: 'gpu.credential_required'; data: GpuCredentialRequiredData }
  | { event: 'error'; data: ErrorEventData };

/** 连接状态（顶栏状态灯语义） */
export type StreamStatus = 'online' | 'connecting' | 'offline';

/** 流订阅句柄：close() 幂等 */
export interface StreamHandle {
  close: () => void;
}

export interface StreamCallbacks<E> {
  onEvent: (evt: E) => void;
  onStatus?: (status: StreamStatus) => void;
}
