/**
 * fakeApi.ts —— 可编程 ApiClient 测试替身（仅供测试注入，setApi(fake)）。
 *
 * v1.6 去 mock 化：产品内不再有 mock/演示渠道（ARCHITECTURE §3 v1.6）；
 * 原 mock 引擎承担的"驱动 store/组件行为测试"职责由本替身接管——
 *  - 预置数据：agents/tenant/会话+历史消息/硬件机群/任务/渠道/插件
 *    （src/test/data.ts，clone 后可变，测试间互不串改）；
 *  - 可脚本化流：sendMessage 可挂测试脚本（相对延时动作序列，fake timers
 *    驱动）；也可经 emitConversation/emitGlobal 手动注入任意 SSE 事件；
 *  - 会话流日志：seq 单调（delta/reasoning/agent.activity 自动补号）+
 *    ?after= 重放（接口契约 §7 语义的最小实现）；
 *  - 契约语义：REST 按 404/409/422 抛 ApiError（附件 8MB 上限、渠道
 *    provider 仅 openai|anthropic、基底渠道不可删、builtin 插件不可卸载）。
 * 失败行为：无网络依赖；dispose() 清理全部定时器与订阅（afterEach 调用）。
 */
import { ApiError, type ApiClient, type FinanceSession } from '../api/client';
import type {
  AgentInfo,
  AttachmentMeta,
  AuthSession,
  AuthUser,
  ChemflowSkillList,
  ChemflowTrajectoryDetail,
  ChemflowTrajectorySummary,
  ChemflowMoleculeSummary,
  ChemflowMoleculeDetail,
  ChemflowQpuBackendList,
  ChemflowQpuJob,
  ChemflowQpuPlan,
  Conversation,
  ConversationDetail,
  HardwareNode,
  HardwareNodeAdmin,
  HardwareNodeAdminInput,
  MyChannel,
  MyChannelInput,
  MyNode,
  MyNodeInput,
  AdminCredits,
  CreditEntry,
  CreditsPricing,
  MyCredits,
  HardwareResponse,
  InstallPluginRequest,
  Message,
  ModelChannel,
  ModelChannelInput,
  ModelChannelList,
  ModelSummary,
  PluginInfo,
  PluginList,
  SendMessageAck,
  Task,
  TenantInfo,
  ThinkingLevel,
} from '../types/domain';
import type {
  ConversationStreamEvent,
  GlobalStreamEvent,
  StreamCallbacks,
  StreamHandle,
} from '../types/events';
import {
  TEST_AGENTS,
  TEST_BASE_CHANNEL_REFS,
  TEST_CHANNELS,
  TEST_CONVERSATIONS,
  TEST_HARDWARE_NODES,
  TEST_MESSAGES_BY_CID,
  TEST_PLUGINS,
  TEST_TASKS,
  TEST_TENANT,
} from './data';

/** §5.2 v1.3：单文件上限 8MB（超限 422）。 */
const ATTACHMENT_MAX_BYTES = 8 * 1024 * 1024;
/** kind 判定的文本扩展名集合（mime text/* 之外的补充，契约 §5.2）。 */
const TEXT_EXTENSIONS = new Set([
  '.md', '.txt', '.py', '.json', '.toml', '.csv', '.yaml', '.ts', '.js',
]);
const EVENT_LOG_CAP = 1024;

function nowIso(): string {
  return new Date().toISOString();
}

/** 深拷贝（structuredClone 在 Node18+/现代浏览器均可用）。 */
function clone<T>(value: T): T {
  return structuredClone(value);
}

/** 脚本动作：atMs 为相对上一动作的延时（与既有脚本风格一致，累计调度）。 */
export interface FakeScriptAction {
  atMs: number;
  run: (ctx: FakeScriptContext) => void;
}

/** 脚本运行上下文：事件发射 + 目标会话/消息标识。 */
export interface FakeScriptContext {
  cid: string;
  /** 后端 202 语义预创建的 assistant 消息 id（事件归属者）。 */
  assistantMessageId: string;
  content: string;
  emitConversation(evt: ConversationStreamEvent): void;
  emitGlobal(evt: GlobalStreamEvent): void;
}

export type FakeSendScript = (ctx: FakeScriptContext) => FakeScriptAction[];

export interface FakeApiClient extends ApiClient {
  /** 手动向会话订阅者推送事件（seq 缺省时自动补号，见文件头）。 */
  emitConversation(cid: string, evt: ConversationStreamEvent): void;
  /** 手动切换会话流状态（模拟传输断线/重连）。 */
  emitConversationStatus(cid: string, status: 'online' | 'connecting' | 'offline'): void;
  /** 手动向全局订阅者推送事件（task.updated / hardware.updated / error）。 */
  emitGlobal(evt: GlobalStreamEvent): void;
  /** 设置 sendMessage 的脚本化行为（null = 仅 202 落库，不发事件）。 */
  setSendScript(script: FakeSendScript | null): void;
  /** 最近一次 sendMessage 的 (cid, content, req)——断言请求体用。 */
  readonly lastSendCall: {
    cid: string;
    content: string;
    req: Omit<import('../types/domain').SendMessageRequest, 'content'> | undefined;
  } | null;
  /** v1.20：最近一次 decideConfirmation 调用——断言确认决定用。 */
  readonly lastConfirmationCall: {
    cid: string;
    confirmationId: string;
    decision: 'confirm' | 'cancel';
  } | null;
  /** 清理全部定时器与订阅（afterEach 调用）。 */
  dispose(): void;
}

export interface FakeApiOptions {
  /** 租户角色（v1.2 管理分区可见性用例）；缺省 admin。 */
  tenantRole?: TenantInfo['role'];
  /** ChemFlow 技能目录覆盖（缺省空目录）。 */
  chemflowSkills?: ChemflowSkillList;
  /** ChemFlow 运行摘要覆盖（缺省空；get 时可据此返回空轨迹）。 */
  chemflowTrajectories?: ChemflowTrajectorySummary[];
  /** 单个运行的完整轨迹覆盖（缺省空轨迹）。 */
  chemflowTrajectory?: ChemflowTrajectoryDetail;
  /** 分子原生流水线摘要覆盖（缺省空）。 */
  chemflowMolecules?: ChemflowMoleculeSummary[];
  /** 单个分子流水线详情覆盖（缺省空报告）。 */
  chemflowMolecule?: ChemflowMoleculeDetail;
  /** 真机后端列表覆盖（缺省 ok=false，模拟适配器不可用）。 */
  chemflowQpuBackends?: ChemflowQpuBackendList;
  /** 真机运行历史覆盖（缺省空）。 */
  chemflowQpuJobs?: ChemflowQpuJob[];
  /** 提交真机的返回值覆盖（缺省抛 422，模拟「无导出门电路」）。 */
  chemflowQpuSubmit?: ChemflowQpuJob;
  /** 提交真机时抛出的错误（如 402 余额不足）。 */
  chemflowQpuSubmitError?: Error;
  /** 真机测量分组计划覆盖（缺省 1 组 1 项）。 */
  chemflowQpuPlan?: ChemflowQpuPlan;
  /** 记录被 DELETE 的 run_id / job_id（断言用）。 */
  deletedRuns?: string[];
  clearedRuns?: number;
  deletedQpuJobs?: string[];
}

/** 会话流日志条目：logSeq 为内部单调序号（delta/reasoning/activity 同源）。 */
interface LoggedEvent {
  logSeq: number;
  evt: ConversationStreamEvent;
}

export function createFakeApi(options: FakeApiOptions = {}): FakeApiClient {
  const conversations: Conversation[] = clone(TEST_CONVERSATIONS);
  const messagesByCid = new Map<string, Message[]>(
    Object.entries(clone(TEST_MESSAGES_BY_CID)),
  );
  const tasks: Task[] = clone(TEST_TASKS);
  const nodes: HardwareNode[] = clone(TEST_HARDWARE_NODES);
  const baseNodeIds = new Set(TEST_HARDWARE_NODES.map((n) => n.id));
  const nodeSshKeys = new Map<string, string | null>();
  const nodeExecUrls = new Map<string, string | null>();
  const myChannels = new Map<string, MyChannel>();
  const myNodes = new Map<string, MyNode>();
  const creditBalances = new Map<string, number>([['demo', 1000], ['other', 1000]]);
  let creditMultiplier = 1;
  const creditModelMultipliers: Record<string, number> = {
    'glm-5.3': 1,
    'glm-5.3-flash': 0.6,
  };
  const round6 = (value: number): number => Math.round(value * 1_000_000) / 1_000_000;
  /** 与后端 Billing.pricing() 同构：基价 + 全局倍率 + 各模型倍率 + 生效单价。 */
  const creditPricing = (): CreditsPricing => ({
    currency: '积分', initial_balance: 1000, multiplier: creditMultiplier,
    base_points_per_1k_tokens: 1, base_points_per_cpu_second: 0.02,
    base_points_per_gpu_second: 0.2, base_points_per_qpu_shot: 0.1,
    base_min_qpu_charge: 50,
    points_per_1k_tokens: round6(1 * creditMultiplier),
    points_per_cpu_second: round6(0.02 * creditMultiplier),
    points_per_gpu_second: round6(0.2 * creditMultiplier),
    points_per_qpu_shot: round6(0.1 * creditMultiplier),
    min_qpu_charge: round6(50 * creditMultiplier),
    chars_per_token: 4, token_source: 'estimated (chars/4)',
    model_multipliers: { ...creditModelMultipliers },
    model_points_per_1k_tokens: Object.fromEntries(
      Object.entries(creditModelMultipliers).map(([ref, value]) => [
        ref, round6(1 * creditMultiplier * value),
      ]),
    ),
  });
  const channels: ModelChannel[] = clone(TEST_CHANNELS);
  const plugins: PluginInfo[] = clone(TEST_PLUGINS);
  const tenant: TenantInfo = { ...clone(TEST_TENANT), role: options.tenantRole ?? TEST_TENANT.role };
  // 前端认证测试的最小身份表：产品 UI 仍走真实后端；此处仅验证状态机。
  const authUsers = new Map<string, { password: string; user: AuthUser }>();
  /** 测试替身固定注册验证码；真实后端经 SMTP 发送随机 6 位。 */
  const authCodes = new Map<string, string>();
  let currentAuthUser: AuthUser | null = null;
  const issueAuthSession = (user: AuthUser): AuthSession => {
    currentAuthUser = user;
    return { token: `fake-${user.id}`, expires_at: '2099-01-01T00:00:00+00:00', user: clone(user) };
  };
  /** 附件存储：id → 元数据 + data URL（图片缩略图直接可渲染）。 */
  const attachmentsById = new Map<string, AttachmentMeta & { dataUrl: string }>();
  /** 会话 → 已上传附件 id 集合（sendMessage 校验"未知/跨会话 id → 422"）。 */
  const attachmentIdsByCid = new Map<string, Set<string>>();

  const convSeq = new Map<string, number>();
  const convLog = new Map<string, LoggedEvent[]>();
  const convSubs = new Map<string, Set<(e: ConversationStreamEvent) => void>>();
  const convStatusSubs = new Map<string, Set<(status: 'online' | 'connecting' | 'offline') => void>>();
  const globalSubs = new Set<(e: GlobalStreamEvent) => void>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let sendScript: FakeSendScript | null = null;
  let lastSendCall: FakeApiClient['lastSendCall'] = null;
  let lastConfirmationCall: FakeApiClient['lastConfirmationCall'] = null;

  let idCounter = 100;
  const nextId = (prefix: string): string => {
    idCounter += 1;
    return `${prefix}${idCounter}`;
  };
  const schedule = (atMs: number, run: () => void): void => {
    const t = setTimeout(() => {
      timers.delete(t);
      run();
    }, atMs);
    timers.add(t);
  };

  function requireConversation(cid: string): Conversation {
    const conv = conversations.find((c) => c.id === cid);
    if (!conv) throw new ApiError(404, `会话 ${cid} 不存在`, null);
    return conv;
  }

  // —— 事件发射（seq 自动补号：调用方显式给 seq 时保留，仅推进计数器）——
  function nextSeq(cid: string): number {
    const s = (convSeq.get(cid) ?? 0) + 1;
    convSeq.set(cid, s);
    return s;
  }

  function emitConversation(cid: string, evt: ConversationStreamEvent): void {
    const logSeq = nextSeq(cid);
    const hasOwnSeq =
      evt.event === 'message.delta' || evt.event === 'message.reasoning' || evt.event === 'agent.activity'
        ? typeof (evt.data as { seq?: unknown }).seq === 'number'
        : false;
    const normalized: ConversationStreamEvent = hasOwnSeq
      ? evt
      : evt.event === 'message.delta' || evt.event === 'message.reasoning' || evt.event === 'agent.activity'
        ? ({ event: evt.event, data: { ...evt.data, seq: logSeq } } as ConversationStreamEvent)
        : evt;
    const log = convLog.get(cid) ?? [];
    log.push({ logSeq, evt: normalized });
    if (log.length > EVENT_LOG_CAP) log.splice(0, log.length - EVENT_LOG_CAP);
    convLog.set(cid, log);
    for (const cb of convSubs.get(cid) ?? []) cb(normalized);
  }

  function emitGlobal(evt: GlobalStreamEvent): void {
    for (const cb of globalSubs) cb(evt);
  }

  function emitConversationStatus(
    cid: string,
    status: 'online' | 'connecting' | 'offline',
  ): void {
    for (const cb of convStatusSubs.get(cid) ?? []) cb(status);
  }

  // —— 管理端校验（v1.6：provider 仅真实渠道）——
  const VALID_PROVIDERS = new Set(['openai', 'anthropic']);
  const VALID_THINKING = new Set(['off', 'low', 'high', 'max']);

  function validateChannelInput(input: ModelChannelInput): void {
    if (!input || typeof input.ref !== 'string' || input.ref.trim().length === 0) {
      throw new ApiError(422, '渠道 ref 不能为空', null);
    }
    if (!VALID_PROVIDERS.has(input.provider)) {
      throw new ApiError(422, `未知 provider：${String(input.provider)}`, null);
    }
    if (!VALID_THINKING.has(input.default_thinking)) {
      throw new ApiError(422, `非法 default_thinking：${String(input.default_thinking)}`, null);
    }
  }

  const client: FakeApiClient = {
    async authSendCode(req): Promise<{
      sent: boolean; delivery: string; expires_in_seconds: number; resend_after_seconds: number;
    }> {
      const email = req.email.trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
        throw new ApiError(422, '请输入有效邮箱', null);
      }
      if (authUsers.has(email.toLowerCase())) throw new ApiError(409, '该邮箱已注册', null);
      authCodes.set(email.toLowerCase(), '123456');
      return { sent: true, delivery: 'smtp', expires_in_seconds: 600, resend_after_seconds: 0 };
    },
    async authRegister(req): Promise<AuthSession> {
      const identifier = (req.email ?? req.username ?? '').trim();
      const key = identifier.toLowerCase();
      if (authUsers.has(key)) throw new ApiError(409, '该邮箱已注册', null);
      if (identifier.includes('@') && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(identifier)) {
        throw new ApiError(422, '请输入有效邮箱', null);
      }
      if (identifier.includes('@')) {
        const expected = authCodes.get(key);
        if (!expected || expected !== req.verification_code) {
          throw new ApiError(422, '验证码错误或已过期', null);
        }
        authCodes.delete(key);
      }
      if (req.password.length < 8) throw new ApiError(422, '密码至少 8 位', null);
      const user: AuthUser = {
        id: `usr-${authUsers.size + 1}`,
        username: identifier,
        email: identifier.includes('@') ? identifier : null,
        display_name: req.display_name?.trim() || identifier,
      };
      authUsers.set(key, { password: req.password, user });
      return issueAuthSession(user);
    },
    async authLogin(req): Promise<AuthSession> {
      const identifier = (req.email ?? req.username ?? '').trim();
      const entry = authUsers.get(identifier.toLowerCase());
      if (!entry || entry.password !== req.password) {
        throw new ApiError(401, '用户名或密码错误', null);
      }
      return issueAuthSession(entry.user);
    },
    async authMe(): Promise<{ user: AuthUser; expires_at: string }> {
      if (!currentAuthUser) throw new ApiError(401, '未登录', null);
      return { user: clone(currentAuthUser), expires_at: '2099-01-01T00:00:00+00:00' };
    },
    async authLogout(): Promise<void> {
      currentAuthUser = null;
    },
    async financeSession(): Promise<FinanceSession> {
      if (!currentAuthUser) throw new ApiError(401, '未登录', null);
      return {
        token: 'fake-finance-token',
        user: { id: 1, username: 'qap_fake', email: 'fake@quantumagent.local', role: 'USER' },
      };
    },
    async listAgents(): Promise<AgentInfo[]> {
      return clone(TEST_AGENTS);
    },
    async getTenant(): Promise<TenantInfo> {
      return clone(tenant);
    },
    async listConversations(): Promise<Conversation[]> {
      return clone(conversations);
    },
    async createConversation(req: { agent_id?: string; title?: string }): Promise<Conversation> {
      const conv: Conversation = {
        id: nextId('c-'),
        title: req.title?.trim() || '新会话',
        agent_id: req.agent_id ?? 'orchestrator',
        tenant_id: tenant.id,
        created_at: nowIso(),
      };
      conversations.unshift(clone(conv));
      messagesByCid.set(conv.id, []);
      return clone(conv);
    },
    async deleteConversation(cid: string): Promise<void> {
      requireConversation(cid);
      const active = tasks.filter(
        (task) =>
          task.conversation_id === cid
          && (task.status === 'pending' || task.status === 'running'),
      );
      if (active.length > 0) {
        throw new ApiError(409, `会话 ${cid} 仍有 ${active.length} 个运行中任务`, null);
      }
      const index = conversations.findIndex((conv) => conv.id === cid);
      conversations.splice(index, 1);
      messagesByCid.delete(cid);
      convSeq.delete(cid);
      convLog.delete(cid);
      convSubs.delete(cid);
      for (let i = tasks.length - 1; i >= 0; i -= 1) {
        if (tasks[i].conversation_id === cid) tasks.splice(i, 1);
      }
      const attachmentIds = attachmentIdsByCid.get(cid) ?? new Set<string>();
      for (const attachmentId of attachmentIds) attachmentsById.delete(attachmentId);
      attachmentIdsByCid.delete(cid);
    },
    async decideConfirmation(
      cid: string,
      confirmationId: string,
      decision: 'confirm' | 'cancel',
    ): Promise<{ ok: boolean; confirmation_id: string; decision: string }> {
      requireConversation(cid);
      lastConfirmationCall = { cid, confirmationId, decision };
      return { ok: true, confirmation_id: confirmationId, decision };
    },
    async getConversation(cid: string): Promise<ConversationDetail> {
      const conv = requireConversation(cid);
      return { ...clone(conv), messages: clone(messagesByCid.get(cid) ?? []) };
    },
    async sendMessage(
      cid: string,
      content: string,
      req?: {
        model_ref?: string;
        thinking_level?: ThinkingLevel;
        attachment_ids?: string[];
      },
    ): Promise<SendMessageAck> {
      const conv = requireConversation(cid);
      lastSendCall = { cid, content, req };
      // §5.2 v1.3：未知/跨会话附件 id → 422
      const attachmentIds = Array.isArray(req?.attachment_ids) ? req!.attachment_ids! : [];
      const owned = attachmentIdsByCid.get(cid) ?? new Set<string>();
      const known = attachmentIds.filter((id) => owned.has(id));
      if (known.length !== attachmentIds.length) {
        throw new ApiError(422, '存在未知或不属于该会话的附件 id', null);
      }
      const attMeta: AttachmentMeta[] = [];
      for (const id of known) {
        const stored = attachmentsById.get(id);
        if (stored !== undefined) {
          const { dataUrl: _drop, ...meta } = stored;
          attMeta.push(meta);
        }
      }
      messagesByCid.set(cid, [
        ...(messagesByCid.get(cid) ?? []),
        {
          id: nextId('m-'),
          conversation_id: cid,
          role: 'user',
          content,
          reasoning: '',
          agent_id: conv.agent_id,
          artifacts: [],
          ...(attMeta.length > 0 ? { attachments: attMeta } : {}),
          created_at: nowIso(),
        },
      ]);
      // 202 语义对齐后端：预创建 assistant 消息 id 并作为 message_id 返回
      const assistantId = nextId('m-');
      if (sendScript !== null) {
        const ctx: FakeScriptContext = {
          cid,
          assistantMessageId: assistantId,
          content,
          emitConversation: (evt) => emitConversation(cid, evt),
          emitGlobal,
        };
        let t = 0;
        for (const action of sendScript(ctx)) {
          t += action.atMs;
          const fireAt = t;
          schedule(fireAt, () => action.run(ctx));
        }
      }
      return { message_id: assistantId, run_id: nextId('r-') };
    },
    async listTasks(conversationId?: string | null): Promise<Task[]> {
      const list = conversationId
        ? tasks.filter((tk) => tk.conversation_id === conversationId)
        : tasks;
      return clone(list);
    },
    async getTask(tid: string): Promise<Task> {
      const task = tasks.find((tk) => tk.id === tid);
      if (!task) throw new ApiError(404, `任务 ${tid} 不存在`, null);
      return clone(task);
    },
    async submitGpuCredential(
      tid: string,
      stepId: string,
      username: string,
      credential: string,
    ): Promise<void> {
      const task = tasks.find((tk) => tk.id === tid);
      if (!task) throw new ApiError(404, `任务 ${tid} 不存在`, null);
      if (!task.steps.some((step) => step.id === stepId)) {
        throw new ApiError(404, `步骤 ${stepId} 不存在`, null);
      }
      if (!username.trim() || !credential.trim()) {
        throw new ApiError(422, 'GPU 账号和凭据不能为空', null);
      }
      // 测试替身只验证请求契约；真实凭据由后端保持在任务内存中。
    },
    async deleteTask(tid: string): Promise<void> {
      const index = tasks.findIndex((tk) => tk.id === tid);
      if (index < 0) throw new ApiError(404, `任务 ${tid} 不存在`, null);
      if (tasks[index].status === 'running' || tasks[index].status === 'pending') {
        throw new ApiError(409, `任务 ${tid} 尚未结束`, null);
      }
      tasks.splice(index, 1);
    },
    async cancelTask(tid: string): Promise<Task> {
      const task = tasks.find((tk) => tk.id === tid);
      if (!task) throw new ApiError(404, `任务 ${tid} 不存在`, null);
      if (task.status !== 'running' && task.status !== 'pending') return clone(task);
      task.status = 'cancelled';
      task.steps = task.steps.map((step) =>
        step.status === 'running' || step.status === 'pending'
          ? { ...step, status: 'cancelled', error: 'cancelled by user' }
          : step,
      );
      return clone(task);
    },
    async clearTaskHistory(): Promise<{
      deleted: number;
      deleted_ids: string[];
      skipped_active: number;
    }> {
      const deletedIds = tasks
        .filter((tk) => tk.status !== 'running' && tk.status !== 'pending')
        .map((tk) => tk.id);
      const skippedActive = tasks.length - deletedIds.length;
      for (const id of deletedIds) {
        const index = tasks.findIndex((tk) => tk.id === id);
        if (index >= 0) tasks.splice(index, 1);
      }
      return {
        deleted: deletedIds.length,
        deleted_ids: deletedIds,
        skipped_active: skippedActive,
      };
    },
    async listHardware(): Promise<HardwareResponse> {
      return { nodes: clone(nodes) };
    },
    async startStudioRun() { throw new Error('演示环境没有 QCL 运行时。'); },
    async getStudioRun() { throw new Error('未找到计算任务。'); },
    async cancelStudioRun() { throw new Error('未找到计算任务。'); },
    async listChemflowSkills(): Promise<ChemflowSkillList> {
      return clone(options.chemflowSkills ?? { skills: [], qpu_available: false });
    },
    async listChemflowTrajectories(): Promise<ChemflowTrajectorySummary[]> {
      return clone(options.chemflowTrajectories ?? []);
    },
    async getChemflowTrajectory(runId: string): Promise<ChemflowTrajectoryDetail> {
      const summary = (options.chemflowTrajectories ?? []).find((r) => r.run_id === runId);
      if (!summary) {
        throw new ApiError(404, `chemflow trajectory ${runId} not found`, null);
      }
      if (options.chemflowTrajectory && options.chemflowTrajectory.summary.run_id === runId) {
        return clone(options.chemflowTrajectory);
      }
      return { summary: clone(summary), trajectory: [] };
    },
    async listChemflowMolecules(): Promise<ChemflowMoleculeSummary[]> {
      return clone(options.chemflowMolecules ?? []);
    },
    async deleteChemflowMolecule(runId: string): Promise<void> {
      options.deletedRuns?.push(runId);
    },
    async clearChemflowMolecules(): Promise<{ deleted: number }> {
      const deleted = options.clearedRuns ?? 0;
      return { deleted };
    },
    async listChemflowQpuBackends(): Promise<ChemflowQpuBackendList> {
      return clone(
        options.chemflowQpuBackends ?? { ok: false, backends: [], online: 0, error: 'unavailable' },
      );
    },
    async getChemflowQpuPlan(runId: string): Promise<ChemflowQpuPlan> {
      return clone(
        options.chemflowQpuPlan ?? {
          run_id: runId,
          n_qubits: 4,
          n_terms: 1,
          n_groups: 1,
          groups: [],
        },
      );
    },
    async submitChemflowQpuJob(req: {
      run_id: string;
      shots: number;
      backend?: string | null;
      groups: number;
    }): Promise<ChemflowQpuJob> {
      if (options.chemflowQpuSubmitError) throw options.chemflowQpuSubmitError;
      if (!options.chemflowQpuSubmit) {
        throw new ApiError(422, '该运行没有可导出的门电路', null);
      }
      return clone({ ...options.chemflowQpuSubmit, run_id: req.run_id });
    },
    async listChemflowQpuJobs(): Promise<ChemflowQpuJob[]> {
      return clone(options.chemflowQpuJobs ?? []);
    },
    async deleteChemflowQpuJob(jobId: string): Promise<void> {
      options.deletedQpuJobs?.push(jobId);
    },
    async getChemflowMolecule(runId: string): Promise<ChemflowMoleculeDetail> {
      const summary = (options.chemflowMolecules ?? []).find((r) => r.run_id === runId);
      if (!summary) {
        throw new ApiError(404, `chemflow molecule ${runId} not found`, null);
      }
      if (options.chemflowMolecule && options.chemflowMolecule.run_id === runId) {
        return clone(options.chemflowMolecule);
      }
      return { ...clone(summary), results: [], roles: [], report: '' } as ChemflowMoleculeDetail;
    },
    async uploadAttachment(cid: string, file: File): Promise<AttachmentMeta> {
      requireConversation(cid);
      if (!(file instanceof File)) {
        throw new ApiError(422, '请求体缺少 multipart file 字段', null);
      }
      if (file.size > ATTACHMENT_MAX_BYTES) {
        throw new ApiError(422, `单文件不得超过 8MB（当前 ${file.size} 字节）`, null);
      }
      if (file.size === 0 && file.name !== '') {
        throw new ApiError(422, '空文件不可上传', null);
      }
      const mime = file.type || 'application/octet-stream';
      const lower = file.name.toLowerCase();
      const ext = lower.slice(lower.lastIndexOf('.'));
      const kind: AttachmentMeta['kind'] =
        mime.startsWith('image/')
          ? 'image'
          : mime.startsWith('text/') || TEXT_EXTENSIONS.has(ext)
            ? 'text'
            : 'file';
      const id = nextId('att-');
      let dataUrl = `data:${mime};base64,`;
      if (kind === 'image' && file.size <= 1_048_576) {
        try {
          const buf = new Uint8Array(await file.arrayBuffer());
          let bin = '';
          for (const byte of buf) bin += String.fromCharCode(byte);
          dataUrl = `data:${mime};base64,${btoa(bin)}`;
        } catch {
          /* 环境限制时保留空 data URL */
        }
      }
      const meta: AttachmentMeta & { dataUrl: string } = {
        id,
        name: file.name,
        mime,
        size: file.size,
        kind,
        dataUrl,
      };
      attachmentsById.set(id, meta);
      const owned = attachmentIdsByCid.get(cid) ?? new Set<string>();
      owned.add(id);
      attachmentIdsByCid.set(cid, owned);
      const { dataUrl: _drop, ...rest } = meta;
      return { ...rest };
    },
    attachmentRawUrl(id: string): string {
      const att = attachmentsById.get(id);
      return att?.dataUrl ?? 'data:application/octet-stream,';
    },
    async listAdminModels(): Promise<ModelChannelList> {
      return { models: clone(channels) };
    },
    async listSelectorModels(): Promise<{ models: ModelSummary[] }> {
      const list = await this.listAdminModels();
      return {
        models: list.models.map((c) => ({
          ref: c.ref,
          provider: c.provider,
          model: c.model,
          default_thinking: c.default_thinking,
          has_api_key: c.has_api_key,
        })),
      };
    },
    async putAdminModel(input: ModelChannelInput): Promise<ModelChannel> {
      validateChannelInput(input);
      const idx = channels.findIndex((c) => c.ref === input.ref);
      // api_key_inline 只写入不回显（契约 §5：响应只体现 has_api_key）
      const hadKey = idx >= 0 ? channels[idx].has_api_key : false;
      const entry: ModelChannel = {
        ref: input.ref,
        provider: input.provider,
        model: input.model,
        base_url: input.base_url,
        api_key_env: input.api_key_env,
        has_api_key: hadKey || (input.api_key_inline ?? '').length > 0,
        default_thinking: input.default_thinking,
        timeout_seconds: input.timeout_seconds,
      };
      if (idx >= 0) channels[idx] = entry;
      else channels.push(entry);
      return clone(entry);
    },
    async deleteAdminModel(ref: string): Promise<void> {
      if (TEST_BASE_CHANNEL_REFS.includes(ref)) {
        throw new ApiError(409, `渠道 ${ref} 为基底渠道（config.toml），不可删除`, null);
      }
      const idx = channels.findIndex((c) => c.ref === ref);
      if (idx < 0) throw new ApiError(404, `渠道 ${ref} 不存在`, null);
      channels.splice(idx, 1);
    },
    async listAdminHardwareNodes(): Promise<{ nodes: HardwareNodeAdmin[] }> {
      const out: HardwareNodeAdmin[] = nodes.map((n) => {
        const ssh = nodeSshKeys.get(n.id) ?? null;
        const exec = nodeExecUrls.get(n.id) ?? null;
        return {
          id: n.id,
          kind: n.kind,
          name: n.name,
          model: n.model,
          capacity: n.capacity,
          status: n.status,
          host: n.host ?? null,
          ssh_key: ssh,
          has_ssh_key: Boolean(ssh),
          exec_url: exec,
          utilization: n.utilization,
          allocations: clone(n.allocations),
          metrics: n.metrics,
          is_base: baseNodeIds.has(n.id),
        };
      });
      return { nodes: out };
    },
    async putAdminHardwareNode(id: string, input: HardwareNodeAdminInput): Promise<HardwareNodeAdmin> {
      if (input.kind !== 'gpu' && input.kind !== 'cpu') {
        throw new ApiError(422, '仅支持 gpu/cpu 计算节点', null);
      }
      const metrics =
        input.kind === 'gpu'
          ? { vram_total_gb: input.vram_total_gb ?? 80, vram_used_gb: 0 }
          : {
              cpu_cores: input.cpu_cores ?? 8,
              cpu_usage: 0,
              memory_total_gb: input.memory_total_gb ?? 32,
              memory_used_gb: 0,
            };
      const node: HardwareNode = {
        id,
        kind: input.kind,
        name: input.name,
        model: input.model,
        host: input.host ?? undefined,
        status: input.status ?? 'online',
        utilization: 0,
        capacity: input.capacity,
        metrics: metrics as HardwareNode['metrics'],
        allocations: [],
      };
      const idx = nodes.findIndex((n) => n.id === id);
      if (idx >= 0) nodes[idx] = node;
      else nodes.push(node);
      nodeSshKeys.set(id, input.ssh_key ?? null);
      nodeExecUrls.set(id, input.exec_url ?? null);
      return (await this.listAdminHardwareNodes()).nodes.find((n) => n.id === id)!;
    },
    async deleteAdminHardwareNode(id: string): Promise<void> {
      if (baseNodeIds.has(id)) {
        throw new ApiError(409, `节点 ${id} 为基底节点，不可删除（请覆盖编辑）`, null);
      }
      const idx = nodes.findIndex((n) => n.id === id);
      if (idx < 0) throw new ApiError(404, `节点 ${id} 不存在`, null);
      nodes.splice(idx, 1);
      nodeSshKeys.delete(id);
      nodeExecUrls.delete(id);
    },
    async listMyHardwareNodes(): Promise<{ nodes: MyNode[] }> {
      return { nodes: Array.from(myNodes.values()).map((n) => clone(n)) };
    },
    async putMyHardwareNode(ref: string, input: MyNodeInput): Promise<MyNode> {
      if (input.kind !== 'gpu' && input.kind !== 'cpu') {
        throw new ApiError(422, '仅支持 gpu/cpu 计算节点', null);
      }
      const metrics =
        input.kind === 'gpu'
          ? { vram_total_gb: input.vram_total_gb ?? 80, vram_used_gb: 0 }
          : { cpu_cores: input.cpu_cores ?? 8, cpu_usage: 0, memory_total_gb: input.memory_total_gb ?? 32, memory_used_gb: 0 };
      const node: MyNode = {
        ref, node_ref: `user:demo:${ref}`, kind: input.kind, name: input.name, model: input.model,
        capacity: input.capacity, status: input.status ?? 'online', host: input.host ?? null,
        ssh_key: input.ssh_key ?? null, has_ssh_key: Boolean(input.ssh_key),
        exec_url: input.exec_url ?? null, utilization: 0, allocations: [],
        metrics: metrics as MyNode['metrics'],
      };
      myNodes.set(ref, node);
      return clone(node);
    },
    async deleteMyHardwareNode(ref: string): Promise<void> {
      if (!myNodes.has(ref)) throw new ApiError(404, `节点 ${ref} 不存在`, null);
      myNodes.delete(ref);
    },
    async getMyCredits(): Promise<MyCredits> {
      return {
        tenant_id: tenant.id,
        balance: creditBalances.get(tenant.id) ?? 1000,
        enabled: true,
        pricing: creditPricing(),
        ledger: [],
      };
    },
    async getAdminCredits(): Promise<AdminCredits> {
      return {
        pricing: creditPricing(),
        tenants: Array.from(creditBalances.entries()).map(([tid, bal]) => ({
          tenant_id: tid, name: tid, role: tid === tenant.id ? tenant.role ?? 'user' : 'user',
          enabled: true, balance: bal,
        })),
      };
    },
    async topupCredits(tenantId: string, amount: number): Promise<{ tenant_id: string; balance: number; entry: CreditEntry }> {
      if (!creditBalances.has(tenantId)) throw new ApiError(404, `租户 ${tenantId} 不存在`, null);
      const balance = (creditBalances.get(tenantId) ?? 0) + amount;
      creditBalances.set(tenantId, balance);
      const entry: CreditEntry = { id: `pl-fake-${Date.now()}`, ts: new Date().toISOString(), kind: 'topup', amount, balance_after: balance };
      return { tenant_id: tenantId, balance, entry };
    },
    async updateCreditsMultiplier(multiplier: number): Promise<{ pricing: CreditsPricing }> {
      if (!Number.isFinite(multiplier) || multiplier < 0 || multiplier > 1000) {
        throw new ApiError(422, '倍率需在 0 到 1000 之间', null);
      }
      creditMultiplier = multiplier;
      return { pricing: creditPricing() };
    },
    async updateCreditsModelMultiplier(
      ref: string,
      multiplier: number,
    ): Promise<{ ref: string; multiplier: number; pricing: CreditsPricing }> {
      if (!ref.trim()) throw new ApiError(422, '模型不能为空', null);
      if (!Number.isFinite(multiplier) || multiplier < 0 || multiplier > 1000) {
        throw new ApiError(422, '倍率需在 0 到 1000 之间', null);
      }
      creditModelMultipliers[ref] = multiplier;
      return { ref, multiplier, pricing: creditPricing() };
    },
    async listMyModels(): Promise<{ models: MyChannel[] }> {
      return { models: Array.from(myChannels.values()).map((c) => clone(c)) };
    },
    async putMyModel(ref: string, input: MyChannelInput): Promise<MyChannel> {
      if (!input.base_url || !(input.api_key_env || input.api_key_inline)) {
        throw new ApiError(422, '渠道需要 base_url 与 key 来源', null);
      }
      const prev = myChannels.get(ref);
      const entry: MyChannel = {
        ref,
        model_ref: `user:demo:${ref}`,
        provider: input.provider,
        model: input.model,
        base_url: input.base_url,
        api_key_env: input.api_key_env ?? null,
        has_api_key: Boolean(prev?.has_api_key || input.api_key_inline || input.api_key_env),
        default_thinking: input.default_thinking ?? 'high',
        timeout_seconds: input.timeout_seconds ?? 120,
      };
      myChannels.set(ref, entry);
      return clone(entry);
    },
    async deleteMyModel(ref: string): Promise<void> {
      if (!myChannels.has(ref)) throw new ApiError(404, `渠道 ${ref} 不存在`, null);
      myChannels.delete(ref);
    },
    async listAdminPlugins(): Promise<PluginList> {
      return { plugins: clone(plugins) };
    },
    async installPlugin(req: InstallPluginRequest): Promise<PluginInfo> {
      const source = typeof req?.source_path === 'string' ? req.source_path.trim() : '';
      if (source.length === 0) {
        throw new ApiError(422, 'source_path 不能为空', null);
      }
      const name = source.replace(/\/+$/, '').split(/[\\/]/).pop() ?? source;
      if (plugins.some((p) => p.id === name)) {
        throw new ApiError(409, `插件 ${name} 已存在（重名）`, null);
      }
      const info: PluginInfo = {
        id: name,
        name,
        version: '0.1.0',
        description: `从本地目录 ${source} 安装`,
        enabled: true,
        source: 'installed',
        broken_reason: null,
      };
      plugins.push(info);
      return clone(info);
    },
    async setPluginEnabled(id: string, enabled: boolean): Promise<PluginInfo> {
      const plugin = plugins.find((p) => p.id === id);
      if (!plugin) throw new ApiError(404, `插件 ${id} 不存在`, null);
      plugin.enabled = enabled === true;
      return clone(plugin);
    },
    async uninstallPlugin(id: string): Promise<void> {
      const idx = plugins.findIndex((p) => p.id === id);
      if (idx < 0) throw new ApiError(404, `插件 ${id} 不存在`, null);
      if (plugins[idx].source === 'builtin') {
        throw new ApiError(409, '内置插件不可卸载', null);
      }
      plugins.splice(idx, 1);
    },
    openConversationStream(
      cid: string,
      after: number | null,
      cb: StreamCallbacks<ConversationStreamEvent>,
    ): StreamHandle {
      if (after !== null && Number.isFinite(after)) {
        // 断线重放：同步回放 logSeq > after 的条目（契约 ?after= 语义）
        for (const entry of convLog.get(cid) ?? []) {
          if (entry.logSeq > after) cb.onEvent(entry.evt);
        }
      }
      const set = convSubs.get(cid) ?? new Set();
      convSubs.set(cid, set);
      const notify = (e: ConversationStreamEvent): void => cb.onEvent(e);
      set.add(notify);
      const statusSet = convStatusSubs.get(cid) ?? new Set();
      convStatusSubs.set(cid, statusSet);
      const notifyStatus = (status: 'online' | 'connecting' | 'offline'): void =>
        cb.onStatus?.(status);
      statusSet.add(notifyStatus);
      cb.onStatus?.('online');
      return {
        close: () => {
          set.delete(notify);
          statusSet.delete(notifyStatus);
        },
      };
    },
    openGlobalStream(cb: StreamCallbacks<GlobalStreamEvent>): StreamHandle {
      const notify = (e: GlobalStreamEvent): void => cb.onEvent(e);
      globalSubs.add(notify);
      cb.onStatus?.('online');
      return {
        close: () => {
          globalSubs.delete(notify);
        },
      };
    },
    emitConversation,
    emitConversationStatus,
    emitGlobal,
    setSendScript(script) {
      sendScript = script;
    },
    get lastSendCall() {
      return lastSendCall;
    },
    get lastConfirmationCall() {
      return lastConfirmationCall;
    },
    dispose(): void {
      for (const t of timers) clearTimeout(t);
      timers.clear();
      convSubs.clear();
      globalSubs.clear();
    },
  };

  return client;
}
