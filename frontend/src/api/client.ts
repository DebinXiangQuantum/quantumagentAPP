/**
 * client.ts —— REST + SSE 客户端（严格对齐 docs/ARCHITECTURE.md §5/§7）。
 *
 * 职责：
 *  - RestClient：fetch 封装（Bearer 鉴权、JSON 解析、ApiError 携带状态码与
 *    Retry-After）；
 *  - 会话流 / 全局流：EventSource 封装，断线后**自行接管重连**
 *    （指数退避 nextBackoffMs，上限 30s；会话流带 ?after=<lastSeq> 续传）；
 *  - ApiClient 接口：测试以 src/test/fakeApi.ts 测试替身实现（setApi 注入；
 *    v1.6 起 product 恒为真实后端，无 mock 引擎）。
 *
 * 失败行为：非 2xx → 抛 ApiError；流断开 → onStatus('offline'|'connecting') +
 * 自动重连，恢复后 onStatus('online')；JSON 畸形 → 流事件被丢弃并按 error 上抛。
 */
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
  AdminCredits,
  CreditEntry,
  CreditsPricing,
  MyCredits,
  Conversation,
  ConversationDetail,
  HardwareResponse,
  InstallPluginRequest,
  ModelChannel,
  ModelChannelInput,
  ModelChannelList,
  HardwareNodeAdmin,
  HardwareNodeAdminInput,
  MyChannel,
  MyChannelInput,
  MyNode,
  MyNodeInput,
  ModelSummary,
  PluginInfo,
  PluginList,
  SendMessageAck,
  SendMessageRequest,
  Task,
  TenantInfo,
} from '../types/domain';
import type {
  ConversationStreamEvent,
  GlobalStreamEvent,
  StreamCallbacks,
  StreamHandle,
  StreamStatus,
} from '../types/events';

/** 后端业务错误（401/403/404/422/429…）。 */
export class ApiError extends Error {
  readonly status: number;
  /** 429 时来自 Retry-After 头（秒）；其余为 null */
  readonly retryAfterSeconds: number | null;

  constructor(status: number, message: string, retryAfterSeconds: number | null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * 指数退避：第 attempt 次失败后等待 1000 * 2^attempt ms，封顶 30000ms。
 * attempt < 0 或 NaN 按 0 处理（防御式，不抛异常）。
 */
export function nextBackoffMs(attempt: number): number {
  const a =
    Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  return Math.min(1000 * 2 ** a, 30_000);
}

/**
 * 会话流 URL：/api/v1/conversations/{cid}/stream[?after=<seq>&api_key=<key>]。
 * api_key：EventSource 无法携带 Authorization 头（浏览器 API 限制，MDN），
 * SSE 鉴权必须经查询参数兜底（后端契约 §5 修订，头存在时以头为准）。
 */
export function buildStreamUrl(
  base: string,
  cid: string,
  after: number | null,
  apiKey?: string,
): string {
  const params = new URLSearchParams();
  if (after !== null && Number.isFinite(after)) {
    params.set('after', String(Math.max(0, Math.floor(after))));
  }
  if (apiKey) params.set('api_key', apiKey);
  const qs = params.toString();
  const suffix = qs ? `?${qs}` : '';
  return `${base.replace(/\/+$/, '')}/api/v1/conversations/${encodeURIComponent(cid)}/stream${suffix}`;
}

/** 全局流 URL：/api/v1/events[?api_key=<key>]（鉴权同上，无 after 续传）。 */
export function buildGlobalStreamUrl(base: string, apiKey?: string): string {
  const suffix = apiKey ? `?api_key=${encodeURIComponent(apiKey)}` : '';
  return `${base.replace(/\/+$/, '')}/api/v1/events${suffix}`;
}

/** 隔离 CPU 任务的状态；未验证的 stdout、stderr 仅按文本渲染。 */
export interface StudioRun {
  run_id: string;
  status: 'running' | 'ok' | 'failed' | 'cancelled' | 'timeout';
  stdout: string;
  stderr: string;
  elapsed_s?: number;
  images?: Array<{name: string; data: string}>;
}

/** 平台统一 API 面（真实后端与 Mock 实现同一契约）。 */
/** 量子金融会话（v1.30）：平台登录用户换取的上游登录态（写入同源 localStorage）。 */
export interface FinanceSession {
  token: string;
  /** 量子金融前端 UserInfoDTO：{id, username, email, avatar, role}。 */
  user: Record<string, unknown>;
}

export interface ApiClient {
  startStudioRun(code: string): Promise<StudioRun>;
  getStudioRun(id: string): Promise<StudioRun>;
  cancelStudioRun(id: string): Promise<StudioRun>;
  /** 发送注册邮箱验证码（真实 SMTP 投递）。 */
  authSendCode(req: {
    email: string;
    purpose: 'register';
  }): Promise<{
    sent: boolean;
    delivery: string;
    expires_in_seconds: number;
    resend_after_seconds: number;
  }>;
  /** 注册并登录（邮箱账号必须带 verification_code）。 */
  authRegister(req: {
    email?: string;
    username?: string;
    password: string;
    display_name?: string;
    verification_code?: string;
  }): Promise<AuthSession>;
  /** 邮箱（或历史用户名）+ 密码登录。 */
  authLogin(req: {
    email?: string;
    username?: string;
    password: string;
  }): Promise<AuthSession>;
  /** 当前登录用户（无效/过期令牌 → ApiError 401）。 */
  authMe(): Promise<{ user: AuthUser; expires_at: string }>;
  /** 撤销当前令牌。 */
  authLogout(): Promise<void>;
  /** v1.30：取当前登录用户的量子金融会话（必要时后端自动开通上游账号）。 */
  financeSession(): Promise<FinanceSession>;
  listAgents(): Promise<AgentInfo[]>;
  getTenant(): Promise<TenantInfo>;
  listConversations(limit?: number): Promise<Conversation[]>;
  createConversation(req: { agent_id?: string; title?: string }): Promise<Conversation>;
  /** 删除会话及其消息/任务/附件上下文；运行中任务 → 409。 */
  deleteConversation(cid: string): Promise<void>;
  getConversation(cid: string): Promise<ConversationDetail>;
  /** v1.1：可选 model_ref/thinking_level 覆盖（ARCHITECTURE §5）；v1.3 增 attachment_ids。 */
  sendMessage(cid: string, content: string, req?: Omit<SendMessageRequest, 'content'>): Promise<SendMessageAck>;
  /** v1.20：回应 Agent 的确认闸门 —— confirm=继续计算，cancel=停止。 */
  decideConfirmation(
    cid: string,
    confirmationId: string,
    decision: 'confirm' | 'cancel',
  ): Promise<{ ok: boolean; confirmation_id: string; decision: string }>;
  /** §5.2 v1.3：上传附件（multipart file，单文件 ≤ 8MB，超限 422）。 */
  uploadAttachment(cid: string, file: File): Promise<AttachmentMeta>;
  /** §5.2 v1.3：附件原始字节 URL（<img> 缩略图用；Mock 为 data: URL）。 */
  attachmentRawUrl(id: string): string;
  listTasks(conversationId?: string | null): Promise<Task[]>;
  /** §4 v1.3：取单个任务（嵌套 DAG 下钻用；不存在 → 404）。 */
  getTask(tid: string): Promise<Task>;
  /** 为等待中的 GPU 步临时提供密码/访问密钥（仅内存，不持久化）。 */
  submitGpuCredential(
    tid: string,
    stepId: string,
    username: string,
    credential: string,
  ): Promise<void>;
  /** 删除当前用户的一条已结束任务；运行中任务 → 409。 */
  deleteTask(tid: string): Promise<void>;
  /** 停止运行中/等待中的任务及其节点进程；已结束任务幂等返回。 */
  cancelTask(tid: string): Promise<Task>;
  /** 清空当前用户的已结束任务历史；运行中任务保留。 */
  clearTaskHistory(): Promise<{
    deleted: number;
    deleted_ids: string[];
    skipped_active: number;
  }>;
  listHardware(): Promise<HardwareResponse>;
  /** ChemFlow 可执行技能目录（GET /chemflow/skills）。 */
  listChemflowSkills(): Promise<ChemflowSkillList>;
  /** 当前租户的 ChemFlow 运行摘要列表（GET /chemflow/trajectories）。 */
  listChemflowTrajectories(): Promise<ChemflowTrajectorySummary[]>;
  /** 单次运行的完整轨迹（GET /chemflow/trajectories/{run_id}）。 */
  getChemflowTrajectory(runId: string): Promise<ChemflowTrajectoryDetail>;
  listChemflowMolecules(): Promise<ChemflowMoleculeSummary[]>;
  getChemflowMolecule(runId: string): Promise<ChemflowMoleculeDetail>;
  /** 删除单条分子轨迹（DELETE /chemflow/molecules/{run_id}）。 */
  deleteChemflowMolecule(runId: string): Promise<void>;
  /** 清空当前租户的全部分子轨迹（DELETE /chemflow/molecules）。 */
  clearChemflowMolecules(): Promise<{ deleted: number }>;
  /** 在线 QPU 后端列表（GET /chemflow/qpu/backends，cloud-observed）。 */
  listChemflowQpuBackends(): Promise<ChemflowQpuBackendList>;
  /** 该分子的真机测量分组计划（GET /chemflow/qpu/plan/{run_id}）。 */
  getChemflowQpuPlan(runId: string): Promise<ChemflowQpuPlan>;
  /** 提交真机运行（POST /chemflow/qpu/jobs）；402 = 余额不足。 */
  submitChemflowQpuJob(req: {
    run_id: string;
    shots: number;
    backend?: string | null;
    groups: number;
    /** 上真机的线路：lean=高压缩抗噪（默认）/ min=最小等价 / ansatz=拟设本体。 */
    circuit_source?: string;
  }): Promise<ChemflowQpuJob>;
  /** 当前租户的真机运行历史（GET /chemflow/qpu/jobs）。 */
  listChemflowQpuJobs(): Promise<ChemflowQpuJob[]>;
  /** 删除单条真机运行记录（DELETE /chemflow/qpu/jobs/{job_id}）。 */
  deleteChemflowQpuJob(jobId: string): Promise<void>;
  /** v1.1 管理平台：渠道池（§5）。 */
  listAdminModels(): Promise<ModelChannelList>;
  /** v1.3：任意角色可读的模型选择器列表（输入区下拉数据源）。 */
  listSelectorModels(): Promise<{ models: ModelSummary[] }>;
  putAdminModel(input: ModelChannelInput): Promise<ModelChannel>;
  /** 删除本地覆盖渠道；基底渠道不可删 → ApiError(409)。 */
  deleteAdminModel(ref: string): Promise<void>;
  /** v1.12 租户私有节点（普通用户自带服务器）：列表 / 新增编辑 / 删除。 */
  listMyHardwareNodes(): Promise<{ nodes: MyNode[] }>;
  putMyHardwareNode(ref: string, input: MyNodeInput): Promise<MyNode>;
  deleteMyHardwareNode(ref: string): Promise<void>;
  /** v1.11 租户私有渠道（普通用户自建 API Key）：列表 / 新增编辑 / 删除。 */
  listMyModels(): Promise<{ models: MyChannel[] }>;
  putMyModel(ref: string, input: MyChannelInput): Promise<MyChannel>;
  deleteMyModel(ref: string): Promise<void>;
  /** v1.13 积分：当前租户余额 + 定价 + 账本（GET /me/credits）。 */
  getMyCredits(): Promise<MyCredits>;
  /** v1.13 积分：全部租户余额总览（admin，GET /admin/credits）。 */
  getAdminCredits(): Promise<AdminCredits>;
  /** v1.13 积分：给指定租户充值（admin，POST /admin/credits/{id}/topup）。 */
  topupCredits(tenantId: string, amount: number): Promise<{ tenant_id: string; balance: number; entry: CreditEntry }>;
  /** v1.14 积分：随时调整全局使用倍率（admin，PUT /admin/credits/multiplier）。 */
  updateCreditsMultiplier(multiplier: number): Promise<{ pricing: CreditsPricing }>;
  /** v1.15 积分：按 AI 模型调整对话倍率（admin，PUT /admin/credits/model-multiplier）。 */
  updateCreditsModelMultiplier(
    ref: string,
    multiplier: number,
  ): Promise<{ ref: string; multiplier: number; pricing: CreditsPricing }>;
  /** v1.10 计算节点管理（admin）：列表 / 新增编辑 / 删除。 */
  listAdminHardwareNodes(): Promise<{ nodes: HardwareNodeAdmin[] }>;
  putAdminHardwareNode(id: string, input: HardwareNodeAdminInput): Promise<HardwareNodeAdmin>;
  deleteAdminHardwareNode(id: string): Promise<void>;
  /** v1.1 插件管理（§8）：列表含 builtin/installed/broken。 */
  listAdminPlugins(): Promise<PluginList>;
  installPlugin(req: InstallPluginRequest): Promise<PluginInfo>;
  setPluginEnabled(id: string, enabled: boolean): Promise<PluginInfo>;
  /** builtin 插件不可卸载 → ApiError(409)。 */
  uninstallPlugin(id: string): Promise<void>;
  /** 订阅会话 SSE；after 为已知最大 seq（断线续传），首次传 null。 */
  openConversationStream(
    cid: string,
    after: number | null,
    cb: StreamCallbacks<ConversationStreamEvent>,
  ): StreamHandle;
  /** 订阅全局 SSE（task/hardware 更新、GPU 凭据请求、error）。 */
  openGlobalStream(cb: StreamCallbacks<GlobalStreamEvent>): StreamHandle;
}

/**
 * 后端地址：默认**同源**（''，dev 由 Vite 代理 /api → 127.0.0.1:8000；
 * v1.3 修订——部分内嵌 webview 跨域 fetch 会静默挂起）。VITE_API_BASE
 * 可覆盖为绝对地址（独立部署后端时使用）。
 */
const DEFAULT_BASE =
  (import.meta.env.VITE_API_BASE as string | undefined) ?? '';
/** 注册用户会话令牌的持久化键（localStorage：刷新/重开页面都保持登录）。 */
export const AUTH_TOKEN_STORAGE = 'qap.authToken';
/** 缓存的登录用户资料键（离线/首次刷新即可渲染已登录态，随后再校验令牌）。 */
export const AUTH_USER_STORAGE = 'qap.authUser';
/** 旧演示 Key 键（只作为兼容回退，不再作为产品默认登录态）。 */
const LEGACY_API_KEY_STORAGE = 'qap.apiKey';
/** 「记住账号密码」：用户显式勾选后保存在本机，供下次登录页自动填充。 */
export const REMEMBERED_CREDENTIALS_STORAGE = 'qap.rememberedCredentials';
export interface RememberedCredentials {
  email: string;
  password: string;
}

export function getRememberedCredentials(): RememberedCredentials | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(REMEMBERED_CREDENTIALS_STORAGE);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<RememberedCredentials>;
    if (typeof value.email !== 'string' || typeof value.password !== 'string') return null;
    return { email: value.email, password: value.password };
  } catch {
    return null;
  }
}

export function setRememberedCredentials(email: string, password: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(REMEMBERED_CREDENTIALS_STORAGE, JSON.stringify({ email, password }));
  } catch {
    /* 存储受限时静默降级，不影响登录 */
  }
}

export function clearRememberedCredentials(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(REMEMBERED_CREDENTIALS_STORAGE);
  } catch {
    /* 同上 */
  }
}

/**
 * 读取当前登录令牌。
 *
 * 令牌持久化到 **localStorage**：刷新页面、关闭再打开都保持登录（用户要求
 * “刷新不要被登出”）。旧版本写在 sessionStorage 的令牌会迁移到 localStorage。
 * 退出登录 / 令牌被后端判为失效时清空。
 */
export function getStoredAuthToken(): string | null {
  if (typeof localStorage !== 'undefined') {
    try {
      const persisted = localStorage.getItem(AUTH_TOKEN_STORAGE);
      if (persisted) return persisted;
    } catch {
      /* 存储受限时回退 */
    }
  }
  // 迁移：旧版只在 sessionStorage 的令牌提升为持久化。
  if (typeof sessionStorage !== 'undefined') {
    try {
      const legacy = sessionStorage.getItem(AUTH_TOKEN_STORAGE);
      if (legacy) {
        setStoredAuthToken(legacy);
        return legacy;
      }
    } catch {
      /* 同上 */
    }
  }
  return null;
}

/** 写入登录令牌（持久化，刷新/重开仍保持登录）。 */
export function setStoredAuthToken(token: string): void {
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(AUTH_TOKEN_STORAGE, token);
    } catch {
      /* 隐私模式/测试环境禁用存储时保持内存态会话 */
    }
  }
}

/** 清除登录令牌（localStorage + 旧 sessionStorage 残留一并清理）。 */
export function clearStoredAuthToken(): void {
  for (const store of [typeof localStorage !== 'undefined' ? localStorage : null,
                       typeof sessionStorage !== 'undefined' ? sessionStorage : null]) {
    if (!store) continue;
    try {
      store.removeItem(AUTH_TOKEN_STORAGE);
    } catch {
      /* 同上 */
    }
  }
}

/** 缓存登录用户资料（让刷新瞬间即渲染已登录态，再异步校验令牌）。 */
export function setStoredAuthUser(user: AuthUser | null): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (user) localStorage.setItem(AUTH_USER_STORAGE, JSON.stringify(user));
    else localStorage.removeItem(AUTH_USER_STORAGE);
  } catch {
    /* 存储受限时忽略 */
  }
}

/** 读取缓存的登录用户资料（无/损坏返回 null）。 */
export function getStoredAuthUser(): AuthUser | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(AUTH_USER_STORAGE);
    return raw ? (JSON.parse(raw) as AuthUser) : null;
  } catch {
    return null;
  }
}

export class RestClient implements ApiClient {
  private readonly base: string;
  private readonly explicitKey: string | null;

  constructor(base: string = DEFAULT_BASE, apiKey?: string) {
    this.base = base.replace(/\/+$/, '');
    this.explicitKey = apiKey ?? null;
  }

  /** 每次请求动态读取令牌：登录后无需重建单例即可生效。 */
  private authToken(): string | null {
    if (this.explicitKey !== null) return this.explicitKey;
    const stored = getStoredAuthToken();
    if (stored) return stored;
    if (typeof localStorage !== 'undefined') {
      try {
        return localStorage.getItem(LEGACY_API_KEY_STORAGE);
      } catch {
        return null;
      }
    }
    return null;
  }

  private async request<T>(
    path: string,
    init?: RequestInit,
    authenticate = true,
  ): Promise<T> {
    // multipart（附件上传）由浏览器补 boundary，禁止手工 JSON Content-Type
    const isMultipart =
      typeof FormData !== 'undefined' && init?.body instanceof FormData;
    const apiKey = this.authToken();
    const res = await fetch(`${this.base}${path}`, {
      ...init,
      headers: {
        ...(authenticate && apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        Accept: 'application/json',
        ...(init?.body && !isMultipart ? { 'Content-Type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    });
    if (!res.ok) {
      // 后端错误体为 {"error":{code,message}}（ARCHITECTURE §5）——优先取
      // 业务消息；非 JSON 体（网关/代理错误）退回通用文案。
      let message = `API ${path} 失败：HTTP ${res.status}`;
      try {
        const body = (await res.json()) as { error?: { code?: string; message?: string } };
        if (body?.error?.message) {
          const code = body.error.code ? `（${body.error.code}）` : '';
          message = `${body.error.message}${code}`;
        }
      } catch {
        /* 保留通用文案 */
      }
      const retryAfter = res.headers.get('Retry-After');
      throw new ApiError(
        res.status,
        message,
        retryAfter !== null ? Number(retryAfter) : null,
      );
    }
    // 204/空体安全处理
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async authSendCode(req: {
    email: string;
    purpose: 'register';
  }): Promise<{
    sent: boolean;
    delivery: string;
    expires_in_seconds: number;
    resend_after_seconds: number;
  }> {
    return this.request(
      '/api/v1/auth/email/send-code',
      { method: 'POST', body: JSON.stringify(req) },
      false,
    );
  }

  async authRegister(req: {
    email?: string;
    username?: string;
    password: string;
    display_name?: string;
    verification_code?: string;
  }): Promise<AuthSession> {
    return this.request<AuthSession>(
      '/api/v1/auth/register',
      { method: 'POST', body: JSON.stringify(req) },
      false,
    );
  }

  async authLogin(req: {
    email?: string;
    username?: string;
    password: string;
  }): Promise<AuthSession> {
    return this.request<AuthSession>(
      '/api/v1/auth/login',
      { method: 'POST', body: JSON.stringify(req) },
      false,
    );
  }

  async authMe(): Promise<{ user: AuthUser; expires_at: string }> {
    return this.request('/api/v1/auth/me');
  }

  async authLogout(): Promise<void> {
    await this.request<void>('/api/v1/auth/logout', { method: 'POST' });
  }

  async financeSession(): Promise<FinanceSession> {
    return this.request<FinanceSession>('/api/v1/finance/session', { method: 'POST' });
  }

  listAgents(): Promise<AgentInfo[]> {
    return this.request<AgentInfo[]>('/api/v1/agents');
  }

  getTenant(): Promise<TenantInfo> {
    return this.request<TenantInfo>('/api/v1/tenants/me');
  }

  listConversations(limit?: number): Promise<Conversation[]> {
    const q = limit && limit > 0 ? `?limit=${Math.floor(limit)}` : '';
    return this.request<Conversation[]>(`/api/v1/conversations${q}`);
  }

  createConversation(req: { agent_id?: string; title?: string }): Promise<Conversation> {
    return this.request<Conversation>('/api/v1/conversations', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  deleteConversation(cid: string): Promise<void> {
    return this.request<void>(`/api/v1/conversations/${encodeURIComponent(cid)}`, {
      method: 'DELETE',
    });
  }

  getConversation(cid: string): Promise<ConversationDetail> {
    return this.request<ConversationDetail>(
      `/api/v1/conversations/${encodeURIComponent(cid)}`,
    );
  }

  sendMessage(
    cid: string,
    content: string,
    req?: Omit<SendMessageRequest, 'content'>,
  ): Promise<SendMessageAck> {
    return this.request<SendMessageAck>(
      `/api/v1/conversations/${encodeURIComponent(cid)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({ content, ...(req ?? {}) }),
      },
    );
  }

  decideConfirmation(
    cid: string,
    confirmationId: string,
    decision: 'confirm' | 'cancel',
  ): Promise<{ ok: boolean; confirmation_id: string; decision: string }> {
    return this.request(
      `/api/v1/conversations/${encodeURIComponent(cid)}/confirmations/${encodeURIComponent(confirmationId)}`,
      { method: 'POST', body: JSON.stringify({ decision }) },
    );
  }

  uploadAttachment(cid: string, file: File): Promise<AttachmentMeta> {
    const form = new FormData();
    form.append('file', file, file.name);
    return this.request<AttachmentMeta>(
      `/api/v1/conversations/${encodeURIComponent(cid)}/attachments`,
      { method: 'POST', body: form },
    );
  }

  /**
   * 附件 raw URL：<img> 无法携带 Authorization 头，沿用 SSE 的 ?api_key=
   * 查询参数兜底（原型权衡，见 ARCHITECTURE §5/§13——生产应换一次性 ticket）。
   */
  attachmentRawUrl(id: string): string {
    const token = this.authToken() ?? '';
    return `${this.base}/api/v1/attachments/${encodeURIComponent(id)}/raw?api_key=${encodeURIComponent(token)}`;
  }

  listTasks(conversationId?: string | null): Promise<Task[]> {
    const q = conversationId
      ? `?conversation_id=${encodeURIComponent(conversationId)}`
      : '';
    return this.request<Task[]>(`/api/v1/tasks${q}`);
  }

  getTask(tid: string): Promise<Task> {
    return this.request<Task>(`/api/v1/tasks/${encodeURIComponent(tid)}`);
  }

  submitGpuCredential(
    tid: string,
    stepId: string,
    username: string,
    credential: string,
  ): Promise<void> {
    return this.request<void>(
      `/api/v1/tasks/${encodeURIComponent(tid)}/gpu-credential`,
      {
        method: 'POST',
        body: JSON.stringify({ step_id: stepId, username, credential }),
      },
    );
  }

  deleteTask(tid: string): Promise<void> {
    return this.request<void>(`/api/v1/tasks/${encodeURIComponent(tid)}`, {
      method: 'DELETE',
    });
  }

  cancelTask(tid: string): Promise<Task> {
    return this.request<Task>(`/api/v1/tasks/${encodeURIComponent(tid)}/cancel`, {
      method: 'POST',
    });
  }

  clearTaskHistory(): Promise<{
    deleted: number;
    deleted_ids: string[];
    skipped_active: number;
  }> {
    return this.request('/api/v1/tasks', { method: 'DELETE' });
  }

  listHardware(): Promise<HardwareResponse> {
    return this.request<HardwareResponse>('/api/v1/hardware');
  }

  startStudioRun(code: string): Promise<StudioRun> {
    return this.request('/api/v1/chemflow/studio/runs', {method: 'POST', body: JSON.stringify({code})});
  }

  getStudioRun(id: string): Promise<StudioRun> {
    return this.request('/api/v1/chemflow/studio/runs/' + encodeURIComponent(id));
  }

  cancelStudioRun(id: string): Promise<StudioRun> {
    return this.request('/api/v1/chemflow/studio/runs/' + encodeURIComponent(id) + '/cancel', {method:'POST'});
  }

  listChemflowSkills(): Promise<ChemflowSkillList> {
    return this.request<ChemflowSkillList>('/api/v1/chemflow/skills');
  }

  listChemflowTrajectories(): Promise<ChemflowTrajectorySummary[]> {
    return this.request<ChemflowTrajectorySummary[]>('/api/v1/chemflow/trajectories');
  }

  getChemflowTrajectory(runId: string): Promise<ChemflowTrajectoryDetail> {
    return this.request<ChemflowTrajectoryDetail>(
      `/api/v1/chemflow/trajectories/${encodeURIComponent(runId)}`,
    );
  }

  listChemflowMolecules(): Promise<ChemflowMoleculeSummary[]> {
    return this.request<ChemflowMoleculeSummary[]>('/api/v1/chemflow/molecules');
  }

  getChemflowMolecule(runId: string): Promise<ChemflowMoleculeDetail> {
    return this.request<ChemflowMoleculeDetail>(
      `/api/v1/chemflow/molecules/${encodeURIComponent(runId)}`,
    );
  }

  deleteChemflowMolecule(runId: string): Promise<void> {
    return this.request<void>(`/api/v1/chemflow/molecules/${encodeURIComponent(runId)}`, {
      method: 'DELETE',
    });
  }

  clearChemflowMolecules(): Promise<{ deleted: number }> {
    return this.request<{ deleted: number }>('/api/v1/chemflow/molecules', {
      method: 'DELETE',
    });
  }

  listChemflowQpuBackends(): Promise<ChemflowQpuBackendList> {
    return this.request<ChemflowQpuBackendList>('/api/v1/chemflow/qpu/backends');
  }

  getChemflowQpuPlan(runId: string): Promise<ChemflowQpuPlan> {
    return this.request<ChemflowQpuPlan>(
      `/api/v1/chemflow/qpu/plan/${encodeURIComponent(runId)}`,
    );
  }

  submitChemflowQpuJob(req: {
    run_id: string;
    shots: number;
    backend?: string | null;
    groups: number;
    circuit_source?: string;
  }): Promise<ChemflowQpuJob> {
    return this.request<ChemflowQpuJob>('/api/v1/chemflow/qpu/jobs', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  listChemflowQpuJobs(): Promise<ChemflowQpuJob[]> {
    return this.request<ChemflowQpuJob[]>('/api/v1/chemflow/qpu/jobs');
  }

  deleteChemflowQpuJob(jobId: string): Promise<void> {
    return this.request<void>(`/api/v1/chemflow/qpu/jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
    });
  }

  listAdminModels(): Promise<ModelChannelList> {
    return this.request<ModelChannelList>('/api/v1/admin/models');
  }

  listSelectorModels(): Promise<{ models: ModelSummary[] }> {
    return this.request<{ models: ModelSummary[] }>('/api/v1/models');
  }

  putAdminModel(input: ModelChannelInput): Promise<ModelChannel> {
    return this.request<ModelChannel>(
      `/api/v1/admin/models/${encodeURIComponent(input.ref)}`,
      { method: 'PUT', body: JSON.stringify(input) },
    );
  }

  deleteAdminModel(ref: string): Promise<void> {
    return this.request<void>(
      `/api/v1/admin/models/${encodeURIComponent(ref)}`,
      { method: 'DELETE' },
    );
  }

  listMyHardwareNodes(): Promise<{ nodes: MyNode[] }> {
    return this.request<{ nodes: MyNode[] }>('/api/v1/me/hardware/nodes');
  }

  putMyHardwareNode(ref: string, input: MyNodeInput): Promise<MyNode> {
    return this.request<MyNode>(`/api/v1/me/hardware/nodes/${encodeURIComponent(ref)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  }

  deleteMyHardwareNode(ref: string): Promise<void> {
    return this.request<void>(`/api/v1/me/hardware/nodes/${encodeURIComponent(ref)}`, {
      method: 'DELETE',
    });
  }

  listMyModels(): Promise<{ models: MyChannel[] }> {
    return this.request<{ models: MyChannel[] }>('/api/v1/me/models');
  }

  putMyModel(ref: string, input: MyChannelInput): Promise<MyChannel> {
    return this.request<MyChannel>(`/api/v1/me/models/${encodeURIComponent(ref)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  }

  deleteMyModel(ref: string): Promise<void> {
    return this.request<void>(`/api/v1/me/models/${encodeURIComponent(ref)}`, {
      method: 'DELETE',
    });
  }

  getMyCredits(): Promise<MyCredits> {
    return this.request<MyCredits>('/api/v1/me/credits');
  }

  getAdminCredits(): Promise<AdminCredits> {
    return this.request<AdminCredits>('/api/v1/admin/credits');
  }

  topupCredits(
    tenantId: string,
    amount: number,
  ): Promise<{ tenant_id: string; balance: number; entry: CreditEntry }> {
    return this.request(`/api/v1/admin/credits/${encodeURIComponent(tenantId)}/topup`, {
      method: 'POST',
      body: JSON.stringify({ amount }),
    });
  }

  updateCreditsMultiplier(multiplier: number): Promise<{ pricing: CreditsPricing }> {
    return this.request<{ pricing: CreditsPricing }>('/api/v1/admin/credits/multiplier', {
      method: 'PUT',
      body: JSON.stringify({ multiplier }),
    });
  }

  updateCreditsModelMultiplier(
    ref: string,
    multiplier: number,
  ): Promise<{ ref: string; multiplier: number; pricing: CreditsPricing }> {
    return this.request<{ ref: string; multiplier: number; pricing: CreditsPricing }>(
      '/api/v1/admin/credits/model-multiplier',
      { method: 'PUT', body: JSON.stringify({ ref, multiplier }) },
    );
  }

  listAdminHardwareNodes(): Promise<{ nodes: HardwareNodeAdmin[] }> {
    return this.request<{ nodes: HardwareNodeAdmin[] }>('/api/v1/admin/hardware/nodes');
  }

  putAdminHardwareNode(id: string, input: HardwareNodeAdminInput): Promise<HardwareNodeAdmin> {
    return this.request<HardwareNodeAdmin>(
      `/api/v1/admin/hardware/nodes/${encodeURIComponent(id)}`,
      { method: 'PUT', body: JSON.stringify(input) },
    );
  }

  deleteAdminHardwareNode(id: string): Promise<void> {
    return this.request<void>(
      `/api/v1/admin/hardware/nodes/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    );
  }

  listAdminPlugins(): Promise<PluginList> {
    return this.request<PluginList>('/api/v1/admin/plugins');
  }

  installPlugin(req: InstallPluginRequest): Promise<PluginInfo> {
    return this.request<PluginInfo>('/api/v1/admin/plugins/install', {
      method: 'POST',
      body: JSON.stringify(req),
    });
  }

  setPluginEnabled(id: string, enabled: boolean): Promise<PluginInfo> {
    return this.request<PluginInfo>(
      `/api/v1/admin/plugins/${encodeURIComponent(id)}`,
      { method: 'PUT', body: JSON.stringify({ enabled }) },
    );
  }

  uninstallPlugin(id: string): Promise<void> {
    return this.request<void>(
      `/api/v1/admin/plugins/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    );
  }

  openConversationStream(
    cid: string,
    after: number | null,
    cb: StreamCallbacks<ConversationStreamEvent>,
  ): StreamHandle {
    return new ConversationStream(this.base, cid, after, cb, this.authToken() ?? '');
  }

  openGlobalStream(cb: StreamCallbacks<GlobalStreamEvent>): StreamHandle {
    return new ReconnectingStream(
      () => buildGlobalStreamUrl(this.base, this.authToken() ?? ''),
      ['task.updated', 'hardware.updated', 'gpu.credential_required', 'error'],
      cb as StreamCallbacks<never>,
    );
  }
}

/**
 * 可重连 EventSource 封装。
 * 目的：原生 EventSource 会自动以实现相关策略重连，但契约要求 ?after= 续传 +
 * 指数退避（上限 30s），故在 error 时 close() 后自行接管。
 * 假设：浏览器 EventSource 存在（Mock 模式不走此路径；单测覆盖纯逻辑部分）。
 * 失败行为：error → onStatus('offline') → 退避后 onStatus('connecting') →
 * 重开；成功 open → onStatus('online') 且退避计数清零。
 */
class ReconnectingStream {
  private es: EventSource | null = null;
  private attempt = 0;
  private lastSeq: number | null;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly buildUrlFn: (seq: number | null) => string,
    private readonly eventNames: string[],
    private readonly cb: StreamCallbacks<never>,
    initialSeq: number | null = null,
  ) {
    this.lastSeq = initialSeq;
    this.connect();
  }

  private connect(): void {
    if (this.closed) return;
    this.cb.onStatus?.('connecting');
    const es = new EventSource(this.buildUrlFn(this.lastSeq));
    this.es = es;
    es.onopen = () => {
      this.attempt = 0;
      this.cb.onStatus?.('online');
    };
    es.onerror = (event: Event) => {
      // 服务端业务错误使用 `event: error`，浏览器会把它作为 MessageEvent
      // 派发到 EventSource 的 error 处理器。它不是传输断线，不能关闭流。
      const serverEvent = event as MessageEvent<string>;
      if (typeof serverEvent.data === 'string') {
        try {
          this.cb.onEvent({
            event: 'error',
            data: JSON.parse(serverEvent.data),
          } as never);
        } catch {
          this.cb.onEvent({
            event: 'error',
            data: { code: 'stream.parse', message: 'SSE data 非合法 JSON' },
          } as never);
        }
        return;
      }
      // 真正的传输失败：立即挂断，改由我们的退避策略重连。
      es.close();
      this.es = null;
      if (this.closed) return;
      this.cb.onStatus?.('offline');
      this.timer = setTimeout(() => {
        this.attempt += 1;
        this.connect();
      }, nextBackoffMs(this.attempt));
    };
    for (const name of this.eventNames) {
      // 业务 `error` 事件由 onerror 分支单独处理，避免同一次派发重复回调。
      if (name === 'error') continue;
      es.addEventListener(name, (ev: MessageEvent) => {
        try {
          const data = JSON.parse((ev as MessageEvent<string>).data) as never;
          // 会话流按 seq 单调续传（§7）：delta 与 reasoning 增量都携带 seq
          if (name === 'message.delta' || name === 'message.reasoning' || name === 'message.step') {
            const seq = (data as unknown as { seq?: number }).seq;
            if (typeof seq === 'number' && Number.isFinite(seq)) {
              // 正常重连只会收到 > lastSeq 的事件；若序号回退，说明后端
              // 进程重启后总线从 1 重新计数，旧 after 游标必须同步回退。
              this.lastSeq = this.lastSeq !== null && seq < this.lastSeq
                ? seq
                : Math.max(this.lastSeq ?? 0, seq);
            }
          }
          this.cb.onEvent({ event: name, data } as never);
        } catch {
          // 畸形 JSON：按 error 语义上抛，不让监听器崩溃
          this.cb.onEvent({
            event: 'error',
            data: { code: 'stream.parse', message: 'SSE data 非合法 JSON' },
          } as never);
        }
      });
    }
  }

  close(): void {
    this.closed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.es?.close();
    this.es = null;
  }
}

/** 会话流：URL 携带 ?after=<lastSeq> 续传与 ?api_key= 鉴权（EventSource 限制）。 */
class ConversationStream extends ReconnectingStream {
  constructor(
    base: string,
    cid: string,
    after: number | null,
    cb: StreamCallbacks<ConversationStreamEvent>,
    apiKey: string,
  ) {
    super(
      (seq) => buildStreamUrl(base, cid, seq, apiKey),
      ['message.delta', 'message.reasoning', 'message.step', 'message.completed',
       'agent.activity', 'artifact.created', 'studio.inject', 'confirmation.requested',
       'confirmation.resolved', 'task.updated', 'error'],
      cb as StreamCallbacks<never>,
      after,
    );
  }
}

export type { StreamStatus };
