/**
 * appStore.ts —— 应用数据 store（zustand）：REST bootstrap + SSE 事件归并。
 *
 * 职责：
 *  - bootstrap：并行拉取 agents/tenant/conversations/hardware/tasks/渠道池，
 *    打开全局流并自动选中首个会话（挂载会话流）；渠道池决定初始
 *    模型/思考程度（本地偏好 > 渠道列表首项；思考跟随渠道 default_thinking）；
 *  - 会话流归并：message.reasoning（v1.1 思考增量，先于正文）与 message.delta
 *    分别累积于 streamingByCid；message.completed → 追加完整 assistant 消息
 *    （artifacts + reasoning 全文入库）；
 *  - v1.4 归并：agent.activity 按 message_id→agentId 聚合进
 *    subagentActivityByMessage（专家工作区渐进块数据源；seq 单调门控，
 *    乱序/重复丢弃）；artifact.created 即时插卡（未 completed → 流式消息
 *    临时 artifacts 骨架态；completed 事件携带 artifacts 全量覆盖去重）；
 *  - 全局流归并：task.updated → upsert（未知 task 以事件包络合成占位）；
 *    hardware.updated → 节点替换 + 利用率历史滚动（60s 窗口，cap 30 样本）；
 *  - 顶栏选择（v1.1）：selectModel 切换渠道（思考程度跟随新渠道
 *    default_thinking，除非本会话已手动改过）；selectThinking 手动覆盖
 *    （thinkingTouched 置位，本会话内跨模型切换保持）；
 *  - v1.2 自动建会话（§5）：sendMessage 无活跃会话 → createConversation
 *    （标题=消息前 20 字）→ 发送；404 → 自动新建重试一次；期间 sending
 *    置位（按钮发送中态），非 404 失败 → sendError + failedDraft 内联重试。
 *  - 连接灯：会话流/全局流状态聚合（任一 offline → offline，否则 connecting/online）。
 * 失败行为：bootstrap 失败 → bootError + 可重试（渠道池拉取失败不阻断启动，
 *   仅置空模型选择）；流 error 事件 → streamError（消息区展示，不中断订阅）。
 */
import { create } from 'zustand';
import { getApi } from '../api';
import { ApiError } from '../api/client';
import { t } from '../i18n';
import { useUiStore } from './uiStore';
import { useAppStore as useStudioStore } from '../components/molecule-studio/store/appStore';
import type {
  AgentInfo,
  Artifact,
  AttachmentMeta,
  Conversation,
  HardwareNode,
  Message,
  MessageStep,
  ModelSummary,
  SendMessageAck,
  Task,
  TenantInfo,
  ThinkingLevel,
} from '../types/domain';
import { parseThinkingLevel } from '../types/domain';
import type {
  AgentActivityPhase,
  ConversationStreamEvent,
  GpuCredentialRequiredData,
  GlobalStreamEvent,
  StreamHandle,
  StreamStatus,
  TaskUpdatedData,
} from '../types/events';

/** 利用率滚动窗口：2s tick × 30 = 60s（design.md §6.4）。 */
export const UTIL_HISTORY_CAP = 30;

/** 乐观上屏用户消息的本地序号（真实 id 由后端落库，刷新后替换）。 */
let localMessageSeq = 0;
function nextLocalSeq(): number {
  localMessageSeq += 1;
  return localMessageSeq;
}

interface StreamingMessage {
  messageId: string;
  text: string;
  /** v1.1：思考过程累积缓冲（message.reasoning 增量；与 text 同一缓冲模式） */
  reasoning?: string;
  /** v1.18：按序的思考/工具调用步骤（message.step 事件累积） */
  steps?: MessageStep[];
  /** v1.4：artifact.created 即时插卡缓冲（completed 时被事件全量覆盖）。 */
  artifacts?: Artifact[];
}

/** v1.20：确认闸门待用户回应的请求（confirmation.requested 载荷归一化）。 */
export interface PendingConfirmation {
  confirmationId: string;
  messageId: string;
  question: string;
  summary: string;
}

/**
 * v1.4 单个专家（dispatch_agent 子 Agent）在一条消息内的聚合活动：
 * message_id → agentId 聚合；reasoning/text 增量追加进 text，tool_call
 * 依序记录工具名；dispatch_completed 收束 phase（保留全文供回看）。
 */
/** v1.10：工具调用结构（与后端 agent.activity tool 字段对应） */
export interface SubagentToolCall {
  name: string;
  arguments: string;
}

/**
 * v1.10 子 Agent 活动完整视图（Codex 风格子线程）：
 * - reasoning / text 分离存储（专家工作区渐进块与完整线程抽屉各自取用）
 * - toolCalls 结构化（名称 + 完整参数——用户点开可查看完整执行细节）
 */
export interface SubagentActivity {
  agentId: string;
  phase: AgentActivityPhase;
  /** 思考过程（reasoning_delta 累积；工作区只显摘要，抽屉全文） */
  reasoning: string;
  /** 专家回复正文（text_delta 累积） */
  text: string;
  /** 已调用工具（按调用序，含参数） */
  toolCalls: SubagentToolCall[];
  /** 事件时间线（每次 phase 变化记一条；渲染线程视图的骨架） */
  timeline: Array<{ phase: AgentActivityPhase; at: string; summary?: string }>;
}

/** 发送失败的草稿（内联重试用；附件元数据一并保留以便重试渲染）。 */
export interface FailedDraft {
  content: string;
  attachmentIds: string[];
  attachments: AttachmentMeta[];
}

/** GPU 凭据弹窗上下文（仅内存；关闭或提交后清除，不写 localStorage）。 */
export type GpuCredentialRequest = GpuCredentialRequiredData;

export interface AppDataState {
  booted: boolean;
  bootError: string | null;
  agents: AgentInfo[];
  tenant: TenantInfo | null;
  conversations: Conversation[];
  activeConversationId: string | null;
  /** 已加载过消息的会话（避免重复拉取） */
  loadedCids: Record<string, boolean>;
  messagesByCid: Record<string, Message[]>;
  streamingByCid: Record<string, StreamingMessage | undefined>;
  /**
   * v1.4 专家工作区聚合：message_id → 各 agentId 的 SubagentActivity。
   * 运行中由 MessageBubble 渐进块实时外显；完成后折叠摘要（内存态，
   * 刷新后不回放——活动为流式期 affordance）。
   */
  subagentActivityByMessage: Record<string, SubagentActivity[]>;
  tasks: Task[];
  hardwareNodes: HardwareNode[];
  utilHistoryByNode: Record<string, number[]>;
  connection: StreamStatus;
  streamError: string | null;
  /** 等待用户输入 GPU 密码/访问密钥的请求；null = 当前无需输入。 */
  gpuCredentialRequest: GpuCredentialRequest | null;
  gpuCredentialSubmitting: boolean;
  gpuCredentialError: string | null;

  /** v1.20：确认闸门——按会话挂起的待确认请求（confirmation.requested） */
  pendingConfirmationByCid: Record<string, PendingConfirmation | undefined>;
  /** 正在提交确认决定（按钮禁用态） */
  confirmationSubmitting: boolean;
  confirmationError: string | null;

  /** v1.2 发送中态 + 失败内联重试（design.md §5） */
  sending: boolean;
  sendError: string | null;
  failedDraft: FailedDraft | null;

  /** v1.1 渠道池 + 顶栏选择（§5） */
  modelChannels: ModelSummary[];
  currentModelRef: string | null;
  currentThinkingLevel: ThinkingLevel | null;
  /** 本会话是否手动改过思考程度（改过则切模型不再跟随渠道默认） */
  thinkingTouched: boolean;

  bootstrap: () => Promise<void>;
  retryBootstrap: () => Promise<void>;
  selectConversation: (cid: string) => Promise<void>;
  createConversation: (title?: string) => Promise<Conversation>;
  /** 删除会话及其消息/任务/附件；当前会话删除后自动切到下一条。 */
  deleteConversation: (cid: string) => Promise<void>;
  /**
   * 确保存在活跃会话并返回 cid（无则自动新建，标题=seed 前 20 字）——
   * composer 附件上传前调用（§5.2：附件必须挂在会话下）。
   */
  ensureConversation: (titleSeed: string) => Promise<string>;
  /**
   * v1.2/v1.3 发送：无活跃会话自动建会话（标题=消息前 20 字）；404 自动
   * 重建重试一次；失败 → sendError + failedDraft（retrySend 重发）。
   */
  sendMessage: (
    content: string,
    opts?: { attachmentIds?: string[]; attachments?: AttachmentMeta[] },
  ) => Promise<void>;
  /** 重发失败草稿（无草稿时静默返回）。 */
  retrySend: () => Promise<void>;
  clearSendError: () => void;
  /** 刷新渠道池（设置页保存/删除后调用；保持当前选择若仍存在） */
  refreshModelChannels: () => Promise<void>;
  selectModel: (ref: string) => void;
  selectThinking: (level: ThinkingLevel) => void;
  clearStreamError: () => void;
  /** 清空当前用户已结束的任务历史，并同步移除本地任务列表。 */
  clearTaskHistory: () => Promise<number>;
  /** 删除当前用户的一条已结束任务，并同步移除本地任务列表。 */
  deleteTask: (taskId: string) => Promise<void>;
  /** 停止 DAG 中运行中/等待中的任务（后端同时终止节点进程）。 */
  cancelTask: (taskId: string) => Promise<void>;
  /** 提交一次性 GPU 凭据，恢复等待中的计算步骤。 */
  submitGpuCredential: (username: string, credential: string) => Promise<void>;
  /** 关闭弹窗但保持任务等待（凭据不会写入任何存储）。 */
  dismissGpuCredential: () => void;
  /** v1.20：回应 Agent 的确认闸门（confirm=继续计算 / cancel=停止）。 */
  respondConfirmation: (cid: string, decision: 'confirm' | 'cancel') => Promise<void>;
  /** 仅供测试：复位全部状态并关闭流。 */
  resetForTest: () => void;
}

// —— 流句柄与状态（模块级：非渲染数据，不入 store）——
let convHandle: StreamHandle | null = null;
let globalHandle: StreamHandle | null = null;
let convStatus: StreamStatus = 'connecting';
let globalStatus: StreamStatus = 'connecting';
const lastSeqByCid = new Map<string, number>();
/** 流式占位兜底轮询：SSE 漏掉 message.completed 时，用 REST 详情收束气泡。 */
const streamingPollers = new Map<string, number>();
/** 断线后标记：下一次看到序号回退时，视为服务端事件序号已重置。 */
const resetSeqOnReconnectByCid = new Set<string>();

function combineStatus(): StreamStatus {
  if (convStatus === 'offline' || globalStatus === 'offline') return 'offline';
  if (convStatus === 'connecting' || globalStatus === 'connecting') return 'connecting';
  return 'online';
}

export const useAppStore = create<AppDataState>((set, get) => {
  /** SSE 错误事件畸形时也给出可读文案，绝不把 undefined 拼进 UI。 */
  function formatStreamError(data: unknown): string {
    if (typeof data === 'string' && data.trim()) return data;
    if (data !== null && typeof data === 'object') {
      const record = data as { code?: unknown; message?: unknown };
      const code = typeof record.code === 'string' ? record.code.trim() : '';
      const message = typeof record.message === 'string' ? record.message.trim() : '';
      if (message) return code && code !== message ? `${code}: ${message}` : message;
      if (code) return code;
    }
    return t('error.streamUnknown');
  }

  function recomputeConnection(): void {
    set({ connection: combineStatus() });
  }
  /**
   * §7 seq 单调门控：携带 seq 的事件（delta/reasoning/agent.activity）
   * 若 seq ≤ 已见最大值（乱序/重复，如断线重放）则丢弃，不污染增量拼接。
   * 例外：传输断线后的首个回退序号说明后端事件总线已重启（seq 从 1
   * 重新计数），此时清掉旧游标并接受该事件，否则所有新回复都会被静默丢弃。
   */
  function seqGate(cid: string, seq: unknown): 'accept' | 'drop' | 'reset' {
    if (typeof seq !== 'number' || !Number.isFinite(seq)) return 'accept';
    const last = lastSeqByCid.get(cid) ?? 0;
    if (seq <= last) {
      if (resetSeqOnReconnectByCid.delete(cid)) {
        lastSeqByCid.set(cid, seq);
        return 'reset';
      }
      return 'drop';
    }
    resetSeqOnReconnectByCid.delete(cid);
    lastSeqByCid.set(cid, seq);
    return 'accept';
  }

  /** v1.4 agent.activity 归并：按 message_id → agentId 聚合（见 SubagentActivity）。 */
  function mergeAgentActivity(cid: string, data: import('../types/events').AgentActivityData): void {
    const gate = seqGate(cid, data.seq);
    if (gate === 'drop') return;
    const { message_id: mid, agent_id: agentId, phase, delta, tool } = data;
    set((s) => {
      const list = s.subagentActivityByMessage[mid] ?? [];
      const idx = list.findIndex((a) => a.agentId === agentId);
      const prev: SubagentActivity = idx >= 0
        ? list[idx]
        : { agentId, phase: 'dispatch_started', reasoning: '', text: '', toolCalls: [], timeline: [{ phase: 'dispatch_started', at: new Date().toISOString() }] };
      let next: SubagentActivity;
      const now = new Date().toISOString();
      if (phase === 'reasoning_delta') {
        next = { ...prev, phase, reasoning: prev.reasoning + (typeof delta === 'string' ? delta : '') };
      } else if (phase === 'text_delta') {
        next = { ...prev, phase, text: prev.text + (typeof delta === 'string' ? delta : '') };
      } else if (phase === 'tool_call') {
        // v1.10：tool 是 {name, arguments} 对象（后端实际形状）；兼容字符串
        const call: SubagentToolCall =
          tool !== null && typeof tool === 'object'
            ? {
                name: typeof tool.name === 'string' ? tool.name : 'unknown',
                arguments: typeof tool.arguments === 'string' ? tool.arguments : '',
              }
            : { name: typeof tool === 'string' ? tool : 'unknown', arguments: '' };
        next = {
          ...prev,
          phase,
          toolCalls: [...prev.toolCalls, call],
          timeline: [...prev.timeline, { phase, at: now, summary: call.name }],
        };
      } else if (phase === 'dispatch_started' || phase === 'dispatch_completed') {
        next = { ...prev, phase, timeline: [...prev.timeline, { phase, at: now }] };
      } else {
        next = prev;
      }
      return {
        subagentActivityByMessage: {
          ...s.subagentActivityByMessage,
          [mid]: idx >= 0 ? list.map((a, i) => (i === idx ? next : a)) : [...list, next],
        },
      };
    });
  }

  /**
   * v1.4 artifact.created 即时插卡：消息未 completed → 追加进流式消息
   * 临时 artifacts；已完成 → 就地追加进该消息 artifacts。均按 artifact.id
   * 去重；畸形 artifact（非对象）忽略。
   */
  function insertStreamArtifact(
    cid: string,
    data: import('../types/events').ArtifactCreatedData,
  ): void {
    const artifact = data?.artifact;
    if (artifact === null || typeof artifact !== 'object') return;
    const mid = data.message_id;
    set((s) => {
      const list = s.messagesByCid[cid] ?? [];
      const targetIdx = list.findIndex((m) => m.id === mid);
      if (targetIdx >= 0) {
        const target = list[targetIdx];
        const artifacts = Array.isArray(target.artifacts) ? target.artifacts : [];
        if (artifacts.some((a) => a?.id === artifact.id)) return s;
        const nextList = [...list];
        nextList[targetIdx] = { ...target, artifacts: [...artifacts, artifact] };
        return { messagesByCid: { ...s.messagesByCid, [cid]: nextList } };
      }
      const prev = s.streamingByCid[cid];
      if (!prev || prev.messageId !== mid) return s;
      const temp = Array.isArray(prev.artifacts) ? prev.artifacts : [];
      if (temp.some((a) => a?.id === artifact.id)) return s;
      return {
        streamingByCid: {
          ...s.streamingByCid,
          [cid]: { ...prev, artifacts: [...temp, artifact] },
        },
      };
    });
  }

  /** 把 task.updated 事件落入任务列表（会话流与全局流共用）。
   *  会话流同样会收到“本会话”的 task.updated（见 EventBus.matches）——
   *  必须显式消费；否则会落到末尾的错误兜底分支，被误判成
   *  “连接异常，未收到错误详情”（历史 bug）。 */
  function applyTaskUpdated(data: TaskUpdatedData): void {
    const { task_id: taskId, status, steps } = data;
    set((s) => {
      const idx = s.tasks.findIndex((tk) => tk.id === taskId);
      if (idx >= 0) {
        const tasks = [...s.tasks];
        tasks[idx] = { ...tasks[idx], status, steps };
        return { tasks };
      }
      // 未知任务：以事件包络合成占位（名称/会话关联待后续 listTasks 补全）
      const synthetic: Task = {
        id: taskId,
        conversation_id: s.activeConversationId ?? '',
        tenant_id: '',
        name: t('task.syntheticName', { id: taskId }),
        status,
        steps,
        created_at: new Date().toISOString(),
      };
      return { tasks: [...s.tasks, synthetic] };
    });
  }

  function handleConversationEvent(cid: string, evt: ConversationStreamEvent): void {
    if (evt.event === 'studio.inject') {
      const d = evt.data;
      // 不再自动跳到分子画板：把结构注入画板 store（供卡片按钮随后进入），
      // 由消息里持久化的 `molecule` 结果卡片（3D/能量 + 「查看详细报告」）承接。
      useStudioStore.getState().injectFromAgent({
        format: d.format,
        content: typeof d.content === 'string' ? d.content : '',
        label: typeof d.label === 'string' ? d.label : '',
      });
      return;
    }
    if (evt.event === 'message.step') {
      const { message_id: mid, index, step, delta, seq } = evt.data;
      const gate = seqGate(cid, seq);
      if (gate === 'drop') return;
      set((s) => {
        const prev = s.streamingByCid[cid];
        const base =
          gate === 'reset' || !prev || prev.messageId !== mid
            ? { messageId: mid, text: '', reasoning: '', steps: [] as MessageStep[] }
            : prev;
        const steps = Array.isArray(base.steps) ? [...base.steps] : [];
        if (step && typeof step === 'object') {
          steps[index] = step;
        } else if (typeof delta === 'string' && steps[index]) {
          steps[index] = {
            ...steps[index],
            content: (steps[index].content ?? '') + delta,
          };
        } else {
          return s;
        }
        return {
          streamingByCid: { ...s.streamingByCid, [cid]: { ...base, steps } },
        };
      });
      return;
    }
    if (evt.event === 'message.delta' || evt.event === 'message.reasoning') {
      const { message_id: mid, delta, seq } = evt.data;
      const gate = seqGate(cid, seq);
      if (gate === 'drop') return;
      const field = evt.event === 'message.delta' ? 'text' : 'reasoning';
      set((s) => {
        const prev = s.streamingByCid[cid];
        const base =
          gate === 'reset'
            ? { messageId: mid, text: '', reasoning: '' }
            :
          prev && prev.messageId === mid
            ? prev
            : { messageId: mid, text: '', reasoning: '' };
        return {
          streamingByCid: {
            ...s.streamingByCid,
            [cid]: { ...base, [field]: (field === 'text' ? base.text : base.reasoning ?? '') + delta },
          },
        };
      });
      return;
    }
    if (evt.event === 'agent.activity') {
      mergeAgentActivity(cid, evt.data);
      return;
    }
    if (evt.event === 'artifact.created') {
      insertStreamArtifact(cid, evt.data);
      return;
    }
    if (evt.event === 'message.completed') {
      stopStreamingPoller(cid);
      const { message_id: mid, content, artifacts, reasoning, steps } = evt.data;
      set((s) => {
        const streamed = s.streamingByCid[cid];
        const conv = s.conversations.find((c) => c.id === cid);
        const streamedText = streamed?.messageId === mid ? streamed.text : '';
        const completedText = typeof content === 'string' ? content : '';
        const full: Message = {
          id: mid,
          conversation_id: cid,
          role: 'assistant',
          // 正常情况下用实时增量；若断线/服务重启导致增量被丢弃，
          // 用完成帧全文兜底，不能再生成空消息等刷新后才出现。
          content: streamedText || completedText,
          // completed 的 reasoning 为思考全文（契约 §7）；缺省回退流式缓冲
          reasoning:
            typeof reasoning === 'string'
              ? reasoning
              : streamed?.messageId === mid
                ? streamed.reasoning ?? ''
                : '',
          agent_id: conv?.agent_id ?? 'orchestrator',
          artifacts,
          status: 'completed',
          steps: Array.isArray(steps)
            ? steps
            : streamed?.messageId === mid
              ? streamed.steps ?? []
              : [],
          created_at: new Date().toISOString(),
        };
        const list = s.messagesByCid[cid] ?? [];
        const existing = list.find((m) => m.id === mid);
        const nextStreaming = { ...s.streamingByCid };
        delete nextStreaming[cid];
        // v1.20：消息完成后清掉该消息的待确认（防残留）
        const pending = s.pendingConfirmationByCid[cid];
        const nextPending = { ...s.pendingConfirmationByCid };
        if (pending && (!pending.messageId || pending.messageId === mid)) {
          delete nextPending[cid];
        }
        return {
          messagesByCid: {
            ...s.messagesByCid,
            [cid]: existing
              ? list.map((m) => (m.id === mid ? {
                  ...full,
                  created_at: m.created_at,
                } : m))
              : [...list, full],
          },
          streamingByCid: nextStreaming,
          pendingConfirmationByCid: nextPending,
        };
      });
      return;
    }
    if (evt.event === 'confirmation.requested') {
      const d = evt.data;
      if (typeof d?.confirmation_id !== 'string' || d.confirmation_id.length === 0) return;
      set((s) => ({
        pendingConfirmationByCid: {
          ...s.pendingConfirmationByCid,
          [cid]: {
            confirmationId: d.confirmation_id,
            messageId: typeof d.message_id === 'string' ? d.message_id : '',
            question: typeof d.question === 'string' ? d.question : '',
            summary: typeof d.summary === 'string' ? d.summary : '',
          },
        },
        confirmationError: null,
      }));
      return;
    }
    if (evt.event === 'confirmation.resolved') {
      const d = evt.data;
      set((s) => {
        const pending = s.pendingConfirmationByCid[cid];
        if (!pending || pending.confirmationId !== d?.confirmation_id) return s;
        const next = { ...s.pendingConfirmationByCid };
        delete next[cid];
        return { pendingConfirmationByCid: next, confirmationSubmitting: false };
      });
      return;
    }
    if (evt.event === 'task.updated') {
      // 会话级任务进度：交给共享逻辑，绝不能落到错误兜底分支。
      applyTaskUpdated(evt.data);
      return;
    }
    if (evt.event === 'error') {
      // 仅 error 事件才展示横幅，且不中断订阅（SSE 仍保持）。
      set({ streamError: formatStreamError(evt.data) });
    }
  }

  function handleGlobalEvent(evt: GlobalStreamEvent): void {
    if (evt.event === 'task.updated') {
      applyTaskUpdated(evt.data);
      return;
    }
    if (evt.event === 'hardware.updated') {
      const allNodes = Array.isArray(evt.data.nodes) ? evt.data.nodes : [];
      set((s) => {
        // v1.12 只显示全局节点 + 本租户私有节点（其它租户私有节点不进入 UI）
        const tid = s.tenant?.id ?? null;
        const nodes = allNodes.filter((n) => !n.owner || n.owner === tid);
        const history: Record<string, number[]> = { ...s.utilHistoryByNode };
        for (const node of nodes) {
          const capped = Number.isFinite(node.utilization)
            ? Math.min(1, Math.max(0, node.utilization))
            : 0;
          const arr = [...(history[node.id] ?? []), capped];
          if (arr.length > UTIL_HISTORY_CAP) arr.splice(0, arr.length - UTIL_HISTORY_CAP);
          history[node.id] = arr;
        }
        return { hardwareNodes: nodes, utilHistoryByNode: history };
      });
      return;
    }
    if (evt.event === 'gpu.credential_required') {
      set({
        gpuCredentialRequest: evt.data,
        gpuCredentialError: null,
      });
      return;
    }
    set({ streamError: formatStreamError(evt.data) });
  }

  function stopStreamingPoller(cid: string): void {
    const timer = streamingPollers.get(cid);
    if (timer !== undefined && typeof window !== 'undefined') window.clearTimeout(timer);
    streamingPollers.delete(cid);
  }

  function stopAllStreamingPollers(): void {
    for (const cid of [...streamingPollers.keys()]) stopStreamingPoller(cid);
  }

  /** 若后端已落库当前流式消息，用 REST 详情收束并清除思考占位。 */
  async function reconcileCompleted(cid: string): Promise<boolean> {
    const mid = get().streamingByCid[cid]?.messageId;
    if (!mid) return true;
    try {
      const detail = await getApi().getConversation(cid);
      const persisted = detail.messages.find((m) => m.id === mid);
      if (!persisted) return false;
      // v1.19：202 预创建的 assistant 占位消息（status=running）不是「已完成」——
      // 只有运行结束落库（status=completed）才允许用 REST 详情收束流式态，
      // 否则会在模型仍在思考时清空流式缓冲（表现为「明明在思考却不更新」）。
      if (persisted.status === 'running') return false;
      set((s) => {
        const streamingByCid = { ...s.streamingByCid };
        delete streamingByCid[cid];
        return {
          messagesByCid: { ...s.messagesByCid, [cid]: detail.messages },
          loadedCids: { ...s.loadedCids, [cid]: true },
          streamingByCid,
        };
      });
      stopStreamingPoller(cid);
      return true;
    } catch {
      return false;
    }
  }

  /** SSE 丢帧兜底：每 3s 拉一次会话详情，最长约 5 分钟。 */
  function startStreamingPoller(cid: string): void {
    if (streamingPollers.has(cid) || typeof window === 'undefined') return;
    let attempts = 0;
    const tick = async () => {
      streamingPollers.delete(cid);
      if (!get().streamingByCid[cid]) return;
      const done = await reconcileCompleted(cid);
      if (done) return;
      attempts += 1;
      if (attempts >= 100) return;
      streamingPollers.set(cid, window.setTimeout(() => void tick(), 3000));
    };
    streamingPollers.set(cid, window.setTimeout(() => void tick(), 3000));
  }

  function openConversationStream(cid: string): void {
    convHandle?.close();
    convStatus = 'connecting';
    convHandle = getApi().openConversationStream(cid, lastSeqByCid.get(cid) ?? null, {
      onEvent: (evt) => handleConversationEvent(cid, evt),
      onStatus: (st) => {
        if (st === 'offline') resetSeqOnReconnectByCid.add(cid);
        if (st === 'online' && get().streamingByCid[cid]) {
          void reconcileCompleted(cid).then((done) => {
            if (!done) startStreamingPoller(cid);
          });
        }
        convStatus = st;
        recomputeConnection();
      },
    });
    recomputeConnection();
  }

  /** §5 v1.2 自动建会话标题：消息前 20 字（code point 安全截断）。 */
  function autoTitle(seed: string): string {
    const chars = Array.from(seed);
    return chars.slice(0, 20).join('');
  }

  /**
   * 确保存在活跃会话并返回其 id：无（或 force=true 重建）时自动新建，
   * 标题取 seed 前 20 字（design.md §5 v1.2）。
   */
  async function ensureConversationInner(seed: string, force = false): Promise<string> {
    if (!force) {
      const cid = get().activeConversationId;
      if (cid !== null) return cid;
    }
    const conv = await getApi().createConversation({
      title: autoTitle(seed.length > 0 ? seed : t('chat.autoTitle')),
    });
    set((s) => ({ conversations: [conv, ...s.conversations] }));
    await get().selectConversation(conv.id);
    return conv.id;
  }

  /** §5/v1.1 POST body：可选模型/思考覆盖 + v1.3 attachment_ids（空数组不携带）。 */
  async function postMessageInner(
    cid: string,
    content: string,
    attachmentIds: string[],
  ): Promise<SendMessageAck> {
    const s = get();
    return getApi().sendMessage(cid, content, {
      ...(s.currentModelRef ? { model_ref: s.currentModelRef } : {}),
      ...(s.currentThinkingLevel ? { thinking_level: s.currentThinkingLevel } : {}),
      ...(attachmentIds.length > 0 ? { attachment_ids: attachmentIds } : {}),
    });
  }

  async function bootstrapInner(): Promise<void> {    const api = getApi();
    const [agents, tenant, conversations, hardware, tasks, channelList] =
      await Promise.all([
        api.listAgents(),
        api.getTenant(),
        api.listConversations(),
        api.listHardware(),
        api.listTasks(),
        // 渠道池失败不阻断启动（管理 API 可能未部署）
        // v1.3：选择器走任意角色可读的 /models（普通用户 admin 端点 403）
        api.listSelectorModels().catch(() => ({ models: [] })),
      ]);
    const channels = Array.isArray(channelList?.models) ? channelList.models : [];
    // 初始选择：可用的本地偏好 > 首个已配置密钥渠道 > 渠道列表首项。
    // 后者保证演示环境不会默认落到缺密钥渠道（如未配置 ANTHROPIC_API_KEY）。
    const prefs = useUiStore.getState();
    const preferred =
      prefs.defaultModelRef !== null
        ? channels.find((c) => c.ref === prefs.defaultModelRef && c.has_api_key)
        : undefined;
    const initialChannel =
      preferred ?? channels.find((c) => c.has_api_key) ?? channels[0] ?? null;
    const initialThinking =
      prefs.defaultThinking ??
      (initialChannel ? parseThinkingLevel(initialChannel.default_thinking) : null);
    set({
      agents,
      tenant,
      conversations,
      hardwareNodes: hardware.nodes,
      tasks,
      gpuCredentialError: null,
      modelChannels: channels,
      currentModelRef: initialChannel?.ref ?? null,
      currentThinkingLevel: initialThinking,
      thinkingTouched: prefs.defaultThinking !== null,
      bootError: null,
    });
    // 全局流（task/hardware 事件）
    globalHandle?.close();
    globalStatus = 'connecting';
    globalHandle = api.openGlobalStream({
      onEvent: handleGlobalEvent,
      onStatus: (st) => {
        globalStatus = st;
        recomputeConnection();
      },
    });
    // 自动选中首个会话并挂载消息
    if (conversations.length > 0 && get().activeConversationId === null) {
      await get().selectConversation(conversations[0].id);
    }
    set({ booted: true });
  }

  return {
    booted: false,
    bootError: null,
    agents: [],
    tenant: null,
    conversations: [],
    activeConversationId: null,
    loadedCids: {},
    messagesByCid: {},
    streamingByCid: {},
    subagentActivityByMessage: {},
    tasks: [],
    hardwareNodes: [],
    utilHistoryByNode: {},
    connection: 'connecting',
    streamError: null,
    gpuCredentialRequest: null,
    gpuCredentialSubmitting: false,
    gpuCredentialError: null,
    pendingConfirmationByCid: {},
    confirmationSubmitting: false,
    confirmationError: null,
    sending: false,
    sendError: null,
    failedDraft: null,
    modelChannels: [],
    currentModelRef: null,
    currentThinkingLevel: null,
    thinkingTouched: false,

    bootstrap: async () => {
      if (get().booted) return;
      try {
        await bootstrapInner();
      } catch (err) {
        set({
          bootError:
            err instanceof Error ? err.message : t('error.boot'),
        });
      }
    },

    retryBootstrap: async () => {
      set({ bootError: null, booted: false });
      try {
        await bootstrapInner();
      } catch (err) {
        set({
          bootError:
            err instanceof Error ? err.message : t('error.boot'),
        });
      }
    },

    selectConversation: async (cid) => {
      set({ activeConversationId: cid, streamError: null });
      openConversationStream(cid);
      if (!get().loadedCids[cid]) {
        try {
          const detail = await getApi().getConversation(cid);
          set((s) => ({
            messagesByCid: { ...s.messagesByCid, [cid]: detail.messages },
            loadedCids: { ...s.loadedCids, [cid]: true },
          }));
        } catch (err) {
          set({
            streamError:
              err instanceof Error
                ? t('error.messagesLoadDetail', { message: err.message })
                : t('error.messagesLoad'),
          });
        }
      }
    },

    createConversation: async (title) => {
      // v1.1：agent_id 缺省 = orchestrator 编排入口（契约 §4）
      const conv = await getApi().createConversation({ title });
      set((s) => ({ conversations: [conv, ...s.conversations] }));
      await get().selectConversation(conv.id);
      return conv;
    },

    deleteConversation: async (cid) => {
      await getApi().deleteConversation(cid);
      const wasActive = get().activeConversationId === cid;
      const remaining = get().conversations.filter((conv) => conv.id !== cid);
      const nextId = wasActive ? remaining[0]?.id ?? null : get().activeConversationId;

      if (wasActive) {
        convHandle?.close();
        convHandle = null;
        lastSeqByCid.delete(cid);
      }
      set((s) => {
        const messagesByCid = { ...s.messagesByCid };
        const loadedCids = { ...s.loadedCids };
        const streamingByCid = { ...s.streamingByCid };
        delete messagesByCid[cid];
        delete loadedCids[cid];
        delete streamingByCid[cid];
        return {
          conversations: remaining,
          activeConversationId: nextId,
          messagesByCid,
          loadedCids,
          streamingByCid,
          tasks: s.tasks.filter((task) => task.conversation_id !== cid),
          ...(wasActive ? { streamError: null, sendError: null, failedDraft: null } : {}),
        };
      });

      if (wasActive && nextId !== null) {
        await get().selectConversation(nextId);
      } else if (wasActive) {
        convStatus = 'online';
        recomputeConnection();
      }
    },

    ensureConversation: async (titleSeed) => ensureConversationInner(titleSeed),

    sendMessage: async (content, opts) => {
      const trimmed = content.trim();
      const attachmentIds = Array.isArray(opts?.attachmentIds)
        ? opts!.attachmentIds
        : [];
      const attachments = Array.isArray(opts?.attachments) ? opts!.attachments : [];
      // 纯空白且无附件不发送；发送中防重入（按钮同时置禁用）
      if ((trimmed.length === 0 && attachmentIds.length === 0) || get().sending) {
        return;
      }
      set({ sending: true, sendError: null, failedDraft: null });
      try {
        let cid = await ensureConversationInner(trimmed);
        let ack: SendMessageAck;
        try {
          ack = await postMessageInner(cid, trimmed, attachmentIds);
        } catch (err) {
          // §5 v1.2：会话 404（如后端重启内存态清空）→ 自动新建重试一次
          if (err instanceof ApiError && err.status === 404) {
            cid = await ensureConversationInner(trimmed, true);
            ack = await postMessageInner(cid, trimmed, attachmentIds);
          } else {
            throw err;
          }
        }
        // 202 语义（契约 §5 修订）：ack.message_id 是后端**预创建的 assistant
        // 消息** id（SSE 增量归属者），绝不能用作本地用户消息 id——否则
        // message.completed 的按 id 去重会把 assistant 消息连同 artifacts 吞掉。
        // 用户消息用本地临时 id 上屏；刷新后以后端落库的真实消息为准。
        // 202 返回即建立空流式占位：即使模型首个 token 尚未到达，气泡也会立即
        // 显示动态思考指示器；若更早的事件已建立/完成真实消息则不覆盖。
        set((s2) => {
          const completed = (s2.messagesByCid[cid] ?? []).some((m) => m.id === ack.message_id);
          if (s2.streamingByCid[cid] || completed) return s2;
          return {
            streamingByCid: {
              ...s2.streamingByCid,
              [cid]: { messageId: ack.message_id, text: '', reasoning: '' },
            },
          };
        });
        if (get().streamingByCid[cid]) startStreamingPoller(cid);
        const localUserId = `local-user-${nextLocalSeq()}`;
        // 会话标题自动生成（用户走查反馈）：自动建会话的标题可能因 seed
        // 为空而缺失——首条真实消息发出后，把侧栏标题同步为消息摘要
        set((s2) => ({
          conversations: s2.conversations.map((c) =>
            c.id === cid && (c.title.length === 0 || c.title === t('chat.autoTitle'))
              ? { ...c, title: autoTitle(trimmed) }
              : c,
          ),
        }));
        set((s2) => {
          const list = s2.messagesByCid[cid] ?? [];
          if (list.some((m) => m.id === localUserId)) return s2;
          const userMsg: Message = {
            id: localUserId,
            conversation_id: cid,
            role: 'user',
            content: trimmed,
            agent_id: 'orchestrator',
            artifacts: [],
            ...(attachments.length > 0 ? { attachments } : {}),
            created_at: new Date().toISOString(),
          };
          return {
            messagesByCid: { ...s2.messagesByCid, [cid]: [...list, userMsg] },
          };
        });
      } catch (err) {
        // 失败内联重试：保留草稿（含附件），composer 展示重试按钮
        set({
          sendError:
            err instanceof ApiError
              ? `${err.status}: ${err.message}`
              : err instanceof Error
                ? err.message
                : t('error.send'),
          failedDraft: { content: trimmed, attachmentIds, attachments },
        });
      } finally {
        set({ sending: false });
      }
    },

    retrySend: async () => {
      const draft = get().failedDraft;
      if (draft === null) return;
      set({ failedDraft: null });
      await get().sendMessage(draft.content, {
        attachmentIds: draft.attachmentIds,
        attachments: draft.attachments,
      });
    },

    clearSendError: () => set({ sendError: null, failedDraft: null }),

    refreshModelChannels: async () => {
      const list = await getApi().listSelectorModels();
      const channels = Array.isArray(list?.models) ? list.models : [];
      set((s) => {
        const stillThere =
          s.currentModelRef !== null &&
          channels.some((c) => c.ref === s.currentModelRef);
        const nextRef = stillThere ? s.currentModelRef : channels[0]?.ref ?? null;
        const nextChannel = channels.find((c) => c.ref === nextRef) ?? null;
        return {
          modelChannels: channels,
          currentModelRef: nextRef,
          // 当前选择被删除 → 回到首渠道默认思考；否则保持
          currentThinkingLevel: stillThere
            ? s.currentThinkingLevel
            : nextChannel
              ? parseThinkingLevel(nextChannel.default_thinking)
              : null,
          thinkingTouched: stillThere ? s.thinkingTouched : false,
        };
      });
    },

    selectModel: (ref) => {
      set((s) => {
        const channel = s.modelChannels.find((c) => c.ref === ref);
        if (!channel) return s; // 未知渠道忽略
        // 思考程度：本会话未手动改过 → 跟随新渠道 default_thinking
        const thinking = s.thinkingTouched
          ? s.currentThinkingLevel
          : parseThinkingLevel(channel.default_thinking);
        // 粘性修复（用户走查反馈）：手动选模型同时持久化到 uiStore
        // localStorage——刷新/bootstrap 不再重置回渠道列表首项
        useUiStore.getState().setDefaultModelRef(ref);
        return { currentModelRef: ref, currentThinkingLevel: thinking };
      });
    },

    selectThinking: (level) => {
      set({ currentThinkingLevel: level, thinkingTouched: true });
    },

    clearStreamError: () => set({ streamError: null }),

    clearTaskHistory: async () => {
      const result = await getApi().clearTaskHistory();
      const deleted = new Set(result.deleted_ids);
      set((s) => ({
        tasks: s.tasks.filter((task) => !deleted.has(task.id)),
      }));
      return result.deleted;
    },

    deleteTask: async (taskId) => {
      await getApi().deleteTask(taskId);
      set((s) => ({ tasks: s.tasks.filter((task) => task.id !== taskId) }));
    },

    cancelTask: async (taskId) => {
      const updated = await getApi().cancelTask(taskId);
      set((s) => ({
        tasks: s.tasks.map((task) => (task.id === taskId ? updated : task)),
      }));
    },

    submitGpuCredential: async (username, credential) => {
      const request = get().gpuCredentialRequest;
      if (
        !request
        || !username.trim()
        || !credential.trim()
        || get().gpuCredentialSubmitting
      ) return;
      set({ gpuCredentialSubmitting: true, gpuCredentialError: null });
      try {
        await getApi().submitGpuCredential(
          request.task_id,
          request.step_id,
          username,
          credential,
        );
        set({ gpuCredentialRequest: null, gpuCredentialSubmitting: false });
      } catch (err) {
        set({
          gpuCredentialSubmitting: false,
          gpuCredentialError: err instanceof Error ? err.message : t('gpuCredential.error'),
        });
      }
    },

    dismissGpuCredential: () => set({ gpuCredentialRequest: null, gpuCredentialError: null }),

    respondConfirmation: async (cid, decision) => {
      const pending = get().pendingConfirmationByCid[cid];
      if (!pending || get().confirmationSubmitting) return;
      set({ confirmationSubmitting: true, confirmationError: null });
      try {
        await getApi().decideConfirmation(cid, pending.confirmationId, decision);
        set((s) => {
          const next = { ...s.pendingConfirmationByCid };
          // 只清本次回应的那一条（SSE confirmation.resolved 也会清）
          if (next[cid]?.confirmationId === pending.confirmationId) delete next[cid];
          return { pendingConfirmationByCid: next, confirmationSubmitting: false };
        });
      } catch (err) {
        set({
          confirmationSubmitting: false,
          confirmationError:
            err instanceof Error ? err.message : t('confirmation.error'),
        });
      }
    },

    resetForTest: () => {
      // 登录切换和退出同样经过这里，不能把上一个用户的代码和结果带到下一次会话。
      useStudioStore.setState(useStudioStore.getInitialState());
      stopAllStreamingPollers();
      convHandle?.close();
      convHandle = null;
      globalHandle?.close();
      globalHandle = null;
      convStatus = 'connecting';
      globalStatus = 'connecting';
      lastSeqByCid.clear();
      resetSeqOnReconnectByCid.clear();
      set({
        booted: false,
        bootError: null,
        agents: [],
        tenant: null,
        conversations: [],
        activeConversationId: null,
        loadedCids: {},
        messagesByCid: {},
        streamingByCid: {},
        subagentActivityByMessage: {},
        tasks: [],
        hardwareNodes: [],
        utilHistoryByNode: {},
        connection: 'connecting',
        streamError: null,
        gpuCredentialRequest: null,
        gpuCredentialSubmitting: false,
        gpuCredentialError: null,
        pendingConfirmationByCid: {},
        confirmationSubmitting: false,
        confirmationError: null,
        sending: false,
        sendError: null,
        failedDraft: null,
        modelChannels: [],
        currentModelRef: null,
        currentThinkingLevel: null,
        thinkingTouched: false,
      });
    },
  };
});
