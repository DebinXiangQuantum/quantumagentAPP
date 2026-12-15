/**
 * appStore.test.ts —— 数据 store 的可观察行为测试（注入 fakeApi 替身驱动）。
 *
 * v1.6 去 mock 化：数据全部来自 src/test/fakeApi.ts 预置/脚本注入，
 * 行为语义保持既有断言（202 上屏、流式归并、upsert、自动建会话三分支）。
 * 覆盖：
 *  1. bootstrap：agents/tenant/会话/硬件/任务全部落库，自动选中首个会话并
 *     挂载消息；连接灯 online；
 *  2. sendMessage：用户消息即时上屏（202 语义）→ SSE delta 累积为流式消息 →
 *     completed 后转完整消息（含 artifacts），流式态清除；
 *  3. task.updated upsert（未知 task 以事件包络合成）、hardware.updated 更新
 *     节点并滚动记录利用率历史（60s 窗口 cap）；
 *  4. v1.2 自动建会话三分支：无活跃会话直发自动建会话（标题=前 20 字）、
 *     404 自动重建重试一次、非 404 失败 sendError/failedDraft + retrySend。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore, UTIL_HISTORY_CAP } from './appStore';
import { setApi } from '../api';
import { createFakeApi, type FakeApiClient } from '../test/fakeApi';
import { ApiError } from '../api/client';
import type { Artifact, AttachmentMeta, Conversation, Message } from '../types/domain';
import type { ConversationStreamEvent } from '../types/events';

describe('useAppStore（fakeApi 驱动）', () => {
  let api: FakeApiClient;

  beforeEach(() => {
    vi.useFakeTimers();
    api = createFakeApi();
    setApi(api);
    useAppStore.getState().resetForTest();
  });
  afterEach(() => {
    api.dispose();
    vi.useRealTimers();
  });

  it('bootstrap 加载全部面板数据并连接流', async () => {
    await useAppStore.getState().bootstrap();
    const s = useAppStore.getState();
    expect(s.booted).toBe(true);
    expect(s.bootError).toBeNull();
    expect(s.agents.map((a) => a.id)).toContain('algorithm-designer');
    expect(s.tenant?.id).toBe('demo');
    expect(s.conversations.length).toBeGreaterThanOrEqual(2);
    expect(s.activeConversationId).toBe(s.conversations[0].id);
    expect(s.messagesByCid[s.activeConversationId!].length).toBeGreaterThanOrEqual(2);
    expect(s.hardwareNodes.length).toBeGreaterThanOrEqual(4);
    expect(s.tasks.length).toBeGreaterThanOrEqual(2);
    expect(s.connection).toBe('online');
  });

  it('bootstrap 失败可重试（bootError + retryBootstrap）', async () => {
    let failed = true;
    const flaky = {
      ...api,
      async listAgents() {
        if (failed) throw new Error('backend down');
        return api.listAgents();
      },
    };
    setApi(flaky);
    await useAppStore.getState().bootstrap();
    expect(useAppStore.getState().booted).toBe(false);
    expect(useAppStore.getState().bootError).toBeTruthy();
    failed = false;
    await useAppStore.getState().retryBootstrap();
    expect(useAppStore.getState().booted).toBe(true);
  });

  it('bootstrap 不恢复 GPU 凭据弹窗（连接沿用预配置密钥链路）', async () => {
    const tasks = await api.listTasks();
    setApi({
      ...api,
      async listTasks() {
        return [
          {
            ...tasks[0],
            gpu_credential_pending: [
              {
                step_id: 's-gpu',
                node_id: 'gpu-a100-0',
                node_name: 'A100 #0',
                reason: '请输入 GPU 账号和密码',
              },
            ],
          },
        ];
      },
    });
    await useAppStore.getState().bootstrap();
    expect(useAppStore.getState().gpuCredentialRequest).toBeNull();
  });

  it('deleteTask 成功后移除本地任务；失败时保留任务并向上抛错', async () => {
    await useAppStore.getState().bootstrap();
    expect(useAppStore.getState().tasks.some((task) => task.id === 't-1')).toBe(true);

    await useAppStore.getState().deleteTask('t-1');
    expect(useAppStore.getState().tasks.some((task) => task.id === 't-1')).toBe(false);

    setApi({
      ...api,
      async deleteTask() {
        throw new ApiError(409, '任务 t-2 尚未结束', null);
      },
    });
    await expect(useAppStore.getState().deleteTask('t-2')).rejects.toThrow('尚未结束');
    expect(useAppStore.getState().tasks.some((task) => task.id === 't-2')).toBe(true);
  });

  it('cancelTask 停止运行中任务并替换为取消态', async () => {
    await useAppStore.getState().bootstrap();
    expect(useAppStore.getState().tasks.find((task) => task.id === 't-2')?.status).toBe('running');
    await useAppStore.getState().cancelTask('t-2');
    const cancelled = useAppStore.getState().tasks.find((task) => task.id === 't-2');
    expect(cancelled?.status).toBe('cancelled');
    expect(cancelled?.steps.find((step) => step.id === 's-4')?.status).toBe('cancelled');
  });

  it('deleteConversation 清理该会话的消息、任务与缓存并切到下一条', async () => {
    await useAppStore.getState().bootstrap();
    await useAppStore.getState().selectConversation('c-2');
    const templateTask = useAppStore.getState().tasks[0];
    useAppStore.setState((state) => ({
      tasks: [
        ...state.tasks,
        { ...templateTask, id: 't-900', conversation_id: 'c-2' },
      ],
    }));
    expect(useAppStore.getState().activeConversationId).toBe('c-2');
    expect(useAppStore.getState().tasks.some((task) => task.conversation_id === 'c-2')).toBe(true);

    await useAppStore.getState().deleteConversation('c-2');

    const state = useAppStore.getState();
    expect(state.conversations.some((conv) => conv.id === 'c-2')).toBe(false);
    expect(state.messagesByCid['c-2']).toBeUndefined();
    expect(state.tasks.some((task) => task.conversation_id === 'c-2')).toBe(false);
    expect(state.activeConversationId).toBe('c-1');
  });

  it('bootstrap 默认跳过无密钥渠道，优先选择已配置密钥的模型', async () => {
    setApi({
      ...api,
      async listSelectorModels() {
        return {
          models: [
            {
              ref: 'claude',
              provider: 'anthropic',
              model: 'claude-sonnet-4-5',
              default_thinking: 'off',
              has_api_key: false,
            },
            {
              ref: 'glm-5.3-flash',
              provider: 'openai',
              model: 'glm-5.3-flash',
              default_thinking: 'low',
              has_api_key: true,
            },
          ],
        };
      },
    });

    await useAppStore.getState().bootstrap();

    expect(useAppStore.getState().currentModelRef).toBe('glm-5.3-flash');
  });

  it('sendMessage 全链路：用户消息上屏 → 流式累积 → completed 落库', async () => {
    api.setSendScript(() => [
      {
        atMs: 100,
        run: (c) =>
          c.emitConversation({
            event: 'message.reasoning',
            data: { conversation_id: c.cid, message_id: c.assistantMessageId, delta: '思考…' },
          } as never),
      },
      {
        atMs: 30,
        run: (c) =>
          c.emitConversation({
            event: 'message.delta',
            data: { conversation_id: c.cid, message_id: c.assistantMessageId, delta: '正在合成' },
          } as never),
      },
      {
        atMs: 30,
        run: (c) =>
          c.emitConversation({
            event: 'message.delta',
            data: { conversation_id: c.cid, message_id: c.assistantMessageId, delta: '线路' },
          } as never),
      },
      {
        atMs: 600,
        run: (c) =>
          c.emitConversation({
            event: 'message.completed',
            data: {
              conversation_id: c.cid,
              message_id: c.assistantMessageId,
              reasoning: '思考…',
              artifacts: [
                { id: 'a-1', type: 'circuit', title: 'Ansatz', payload: { qubits: 2, operations: [] } },
                { id: 'a-2', type: 'counts', title: '计数', payload: { shots: 8, qubits: 1, counts: { '0': 4, '1': 4 } } },
              ],
            },
          } as never),
      },
    ]);
    await useAppStore.getState().bootstrap();
    const cid = useAppStore.getState().activeConversationId!;
    const before = useAppStore.getState().messagesByCid[cid].length;
    const sendP = useAppStore.getState().sendMessage('请设计 VQE 线路');
    await vi.advanceTimersByTimeAsync(300);
    // 用户消息已即时上屏（202 语义：不等 SSE）
    expect(useAppStore.getState().messagesByCid[cid].length).toBe(before + 1);
    // 流式累积中（思考先于正文到达，正文已有增量）
    const streaming = useAppStore.getState().streamingByCid[cid];
    expect(streaming).toBeDefined();
    expect((streaming?.text.length ?? 0)).toBeGreaterThan(0);

    await vi.advanceTimersByTimeAsync(2_000);
    // completed 已发生：流式态清除，assistant 消息带 artifacts
    const s = useAppStore.getState();
    expect(s.streamingByCid[cid]).toBeUndefined();
    const msgs = s.messagesByCid[cid];
    const last = msgs[msgs.length - 1];
    expect(last.role).toBe('assistant');
    expect(last.artifacts.map((a) => a.type).sort()).toEqual(['circuit', 'counts']);
    await sendP;
  });

  it('202 返回后立即创建空流式占位：首帧到达前即可显示思考动画', async () => {
    useAppStore.getState().resetForTest();
    await useAppStore.getState().bootstrap();
    const cid = useAppStore.getState().activeConversationId!;
    await useAppStore.getState().sendMessage('延迟回答测试');
    const streaming = useAppStore.getState().streamingByCid[cid];
    expect(streaming).toBeDefined();
    expect(streaming?.text).toBe('');
    expect(streaming?.reasoning).toBe('');
  });

  it('task.updated upsert 新任务；hardware.updated 更新节点与利用率历史（cap）', async () => {
    await useAppStore.getState().bootstrap();
    const nodes = useAppStore.getState().hardwareNodes;
    // 未知任务经全局流 upsert（事件包络合成占位）
    api.emitGlobal({
      event: 'task.updated',
      data: {
        task_id: 't-900',
        status: 'running',
        steps: [{ id: 's-9', name: '新步骤', kind: 'quantum', status: 'running' } as never],
      },
    });
    const withNew = useAppStore.getState().tasks;
    expect(withNew.some((t) => t.id === 't-900' && t.status === 'running')).toBe(true);

    // 利用率历史随 hardware.updated 滚动，窗口 cap = 30（60s / 2s）
    const qpu = nodes.find((n) => n.id === 'qpu-quanta-20q')!;
    for (let i = 0; i < UTIL_HISTORY_CAP + 10; i += 1) {
      api.emitGlobal({
        event: 'hardware.updated',
        data: { nodes: [{ ...qpu, utilization: 0.2 + i * 0.001 }] },
      });
    }
    const history = useAppStore.getState().utilHistoryByNode['qpu-quanta-20q'];
    expect(history.length).toBe(UTIL_HISTORY_CAP);
    // 滚动窗口：最早的样本被挤出，末尾为最新值
    expect(history[history.length - 1]).toBeCloseTo(0.2 + (UTIL_HISTORY_CAP + 9) * 0.001, 5);
    // 节点本身被事件数据替换
    expect(useAppStore.getState().hardwareNodes.length).toBe(1);
  });

  it('GPU 凭据请求来自全局事件；提交后清空且不写本地存储', async () => {
    await useAppStore.getState().bootstrap();
    api.emitGlobal({
      event: 'gpu.credential_required',
      data: {
        task_id: 't-1',
        step_id: 's-0',
        node_id: 'gpu-a100-0',
        node_name: 'A100 #0',
        reason: 'GPU connection requires credentials',
      },
    });
    expect(useAppStore.getState().gpuCredentialRequest?.step_id).toBe('s-0');
    const spy = vi.spyOn(api, 'submitGpuCredential');
    await useAppStore.getState().submitGpuCredential('zhenyusen', 'gpu-secret');
    expect(spy).toHaveBeenCalledWith('t-1', 's-0', 'zhenyusen', 'gpu-secret');
    expect(useAppStore.getState().gpuCredentialRequest).toBeNull();
    if (typeof localStorage !== 'undefined') {
      expect(JSON.stringify(localStorage)).not.toContain('gpu-secret');
    }
  });
});

/** v1.2 自动建会话三分支（design.md §5）：无会话直发 / 404 重建重试一次 / 失败内联重试。 */
describe('sendMessage 自动建会话（v1.2）', () => {
  const conv = (id: string, title: string): Conversation => ({
    id,
    title,
    agent_id: 'orchestrator',
    tenant_id: 'demo',
    created_at: '2026-10-13T09:00:00Z',
  });
  /** 构造可编程 API 桩：create/send 行为按用例注入（基底为 fakeApi）。 */
  function stubApi(overrides: {
    create?: (req: { title?: string }) => Promise<Conversation>;
    send?: (cid: string, content: string) => Promise<{ message_id: string; run_id: string }>;
  }): void {
    const base = createFakeApi();
    setApi({
      ...base,
      createConversation: overrides.create ?? base.createConversation.bind(base),
      sendMessage:
        overrides.send ??
        (async (cid: string) => ({ message_id: `m-${cid}`, run_id: 'r-1' })),
      // 自动建会话测试不订阅流，避免脚本定时器干扰断言
      openConversationStream: () => ({ close: () => undefined }),
      openGlobalStream: () => ({ close: () => undefined }),
    } as never);
  }

  it('分支一：无活跃会话直发 → 自动建会话（标题=消息前 20 字）→ 发送到新会话', async () => {
    const created: Array<{ title?: string }> = [];
    const sentTo: string[] = [];
    stubApi({
      create: async (req) => {
        created.push({ title: req.title });
        return conv('c-new', req.title ?? '');
      },
      send: async (cid) => {
        sentTo.push(cid);
        return { message_id: 'm-9', run_id: 'r-9' };
      },
    });
    useAppStore.getState().resetForTest();
    useAppStore.setState({ activeConversationId: null, conversations: [] });

    await useAppStore.getState().sendMessage('估算 H2 基态能量并给出线路与计数结果');

    expect(created).toHaveLength(1);
    expect(created[0].title).toBe('估算 H2 基态能量并给出线路与计数结果'.slice(0, 20));
    expect(sentTo).toEqual(['c-new']);
    expect(useAppStore.getState().activeConversationId).toBe('c-new');
    // 乐观用户消息落在新建会话中
    const msgs = useAppStore.getState().messagesByCid['c-new'];
    expect(msgs?.some((m) => m.role === 'user' && m.content.includes('H2'))).toBe(true);
    expect(useAppStore.getState().sendError).toBeNull();
  });

  it('分支二：发送返回 404 → 自动新建会话并重试一次成功', async () => {
    let sendCalls = 0;
    stubApi({
      create: async (req) => conv('c-reborn', req.title ?? 'T'),
      send: async (cid) => {
        sendCalls += 1;
        if (sendCalls === 1) {
          throw new ApiError(404, '会话不存在（后端重启）', null);
        }
        expect(cid).toBe('c-reborn');
        return { message_id: 'm-10', run_id: 'r-10' };
      },
    });
    useAppStore.getState().resetForTest();
    useAppStore.setState({
      activeConversationId: 'c-gone',
      conversations: [conv('c-gone', '旧会话')],
      messagesByCid: {},
    });

    await useAppStore.getState().sendMessage('继续 VQE 优化');

    expect(sendCalls).toBe(2); // 404 → 新建 → 重试一次
    expect(useAppStore.getState().activeConversationId).toBe('c-reborn');
    expect(useAppStore.getState().sendError).toBeNull();
  });

  it('分支三：非 404 失败 → sendError + failedDraft；retrySend 重新发送成功', async () => {
    let fail = true;
    const sentContents: string[] = [];
    stubApi({
      send: async (_cid, content) => {
        sentContents.push(content);
        if (fail) throw new ApiError(429, '超出当日配额', 30);
        return { message_id: 'm-11', run_id: 'r-11' };
      },
    });
    useAppStore.getState().resetForTest();
    useAppStore.setState({ activeConversationId: 'c-1', conversations: [conv('c-1', 'T')], messagesByCid: {} });

    await useAppStore.getState().sendMessage('设计 QAOA 线路');
    expect(useAppStore.getState().sendError).toContain('429');
    expect(useAppStore.getState().failedDraft?.content).toBe('设计 QAOA 线路');
    // 失败：用户消息不上屏（未确认发送成功）
    expect(useAppStore.getState().messagesByCid['c-1']?.length ?? 0).toBe(0);

    fail = false;
    await useAppStore.getState().retrySend();
    expect(sentContents).toEqual(['设计 QAOA 线路', '设计 QAOA 线路']);
    expect(useAppStore.getState().sendError).toBeNull();
    expect(useAppStore.getState().failedDraft).toBeNull();
    expect(useAppStore.getState().messagesByCid['c-1']?.length).toBe(1);
  });

  it('发送中态：sending 置位期间重复调用被忽略', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sends: string[] = [];
    stubApi({
      send: async (_cid, content) => {
        sends.push(content);
        await gate;
        return { message_id: 'm-12', run_id: 'r-12' };
      },
    });
    useAppStore.getState().resetForTest();
    useAppStore.setState({ activeConversationId: 'c-1', conversations: [conv('c-1', 'T')], messagesByCid: {} });

    const first = useAppStore.getState().sendMessage('第一条');
    await Promise.resolve();
    expect(useAppStore.getState().sending).toBe(true);
    await useAppStore.getState().sendMessage('第二条'); // sending 中 → 静默忽略
    release();
    await first;
    expect(sends).toEqual(['第一条']);
    expect(useAppStore.getState().sending).toBe(false);
  });
});

/** v1.3：sendMessage 携带 attachment_ids（空数组不携带，保持既有 POST body 断言兼容）。 */
describe('sendMessage 附件参数（v1.3）', () => {
  it('attachment_ids 非空时进入 POST body；attachments 元数据随乐观用户消息上屏', async () => {
    const sendSpy = vi.fn(async () => ({ message_id: 'm-20', run_id: 'r-20' }));
    const base = createFakeApi();
    setApi({
      ...base,
      sendMessage: sendSpy,
      openConversationStream: () => ({ close: () => undefined }),
      openGlobalStream: () => ({ close: () => undefined }),
    } as never);
    useAppStore.getState().resetForTest();
    useAppStore.setState({ activeConversationId: 'c-1', messagesByCid: {} });

    const meta: AttachmentMeta = {
      id: 'att-9',
      name: '数据.csv',
      mime: 'text/csv',
      size: 1024,
      kind: 'text',
    };
    await useAppStore.getState().sendMessage('分析这个', {
      attachmentIds: ['att-9'],
      attachments: [meta],
    });
    expect(sendSpy).toHaveBeenCalledWith(
      'c-1',
      '分析这个',
      expect.objectContaining({ attachment_ids: ['att-9'] }),
    );
    const msg = useAppStore.getState().messagesByCid['c-1'][0];
    expect(msg.attachments).toEqual([meta]);
  });
});

/**
 * v1.4 事件归并：agent.activity（按 message_id 聚合到 subagentActivityByMessage）
 * 与 artifact.created（即时插卡：未 completed → 流式临时 artifacts；
 * completed → 就地追加/全量覆盖去重）；seq 单调门控（乱序/重复丢弃）。
 */
describe('v1.4 agent.activity / artifact.created 归并', () => {
  let emit: ((e: ConversationStreamEvent) => void) | null = null;
  let emitStatus: ((status: 'online' | 'connecting' | 'offline') => void) | null = null;

  beforeEach(() => {
    const base = createFakeApi();
    setApi({
      ...base,
      // 可编程流：捕获 onEvent 供测试注入合成事件（不发真实脚本）
      openConversationStream: (
        _cid: string,
        _after: number | null,
        cb: {
          onEvent: (e: ConversationStreamEvent) => void;
          onStatus?: (status: 'online' | 'connecting' | 'offline') => void;
        },
      ) => {
        emit = cb.onEvent;
        emitStatus = cb.onStatus ?? null;
        return { close: () => undefined };
      },
      openGlobalStream: () => ({ close: () => undefined }),
    } as never);
    useAppStore.getState().resetForTest();
    useAppStore.setState({
      activeConversationId: 'c-1',
      conversations: [
        {
          id: 'c-1',
          title: 'T',
          agent_id: 'orchestrator',
          tenant_id: 'demo',
          created_at: '2026-10-14T09:00:00Z',
        },
      ],
      messagesByCid: { 'c-1': [] },
      loadedCids: { 'c-1': true },
    });
    // selectConversation 已在 resetForTest 后重放：手动打开流（emit 已捕获）
    useAppStore.getState().selectConversation('c-1');
  });
  afterEach(() => {
    emit = null;
    emitStatus = null;
  });

  const activity = (seq: number, phase: string, extra: Record<string, unknown> = {}): void => {
    emit?.({
      event: 'agent.activity',
      data: {
        conversation_id: 'c-1',
        message_id: 'm-a',
        agent_id: 'algorithm-designer',
        phase,
        seq,
        ...extra,
      } as never,
    });
  };

  it('error 事件缺 code/message 时显示可读兜底，不出现 undefined', () => {
    emit?.({ event: 'error', data: {} } as never);
    const message = useAppStore.getState().streamError ?? '';
    expect(message).not.toContain('undefined');
    expect(message.length).toBeGreaterThan(0);
  });

  it('会话流 task.updated 不应被误判为“连接异常”（回归：之前落到错误兜底横幅）', () => {
    useAppStore.setState({ streamError: null });
    emit?.({
      event: 'task.updated',
      data: { task_id: 't-rt', status: 'running', steps: [] },
    } as never);
    expect(useAppStore.getState().streamError).toBeFalsy();
    // 且任务应被 upsert 进任务列表
    const task = useAppStore.getState().tasks.find((tk) => tk.id === 't-rt');
    expect(task?.status).toBe('running');
  });

  const lastMessage = (): Message => {
    const list = useAppStore.getState().messagesByCid['c-1'];
    return list[list.length - 1];
  };

  it('dispatch_started 创建聚合条目；delta 增量按顺序拼接', () => {
    activity(1, 'dispatch_started');
    activity(2, 'reasoning_delta', { delta: '分析问题…' });
    activity(3, 'reasoning_delta', { delta: '选择 ansatz。' });
    activity(4, 'text_delta', { delta: '正在合成线路' });
    let entry = useAppStore.getState().subagentActivityByMessage['m-a'];
    expect(entry).toHaveLength(1);
    const a = entry![0];
    expect(a.agentId).toBe('algorithm-designer');
    expect(a.phase).toBe('text_delta');
    expect(a.text).toBe('正在合成线路');
    expect(a.reasoning).toBe('分析问题…选择 ansatz。');
    expect(a.toolCalls).toEqual([]);
    activity(5, 'dispatch_completed');
    entry = useAppStore.getState().subagentActivityByMessage['m-a'];
    expect(entry![0].phase).toBe('dispatch_completed');
    // 收束后 text/tools 保持（摘要行可回看）
    expect(entry![0].text).toBe('正在合成线路');
  });

  it('tool_call 追加工具名（多次调用按序保留）', () => {
    activity(1, 'dispatch_started');
    activity(2, 'tool_call', { tool: 'query_hardware' });
    activity(3, 'tool_call', { tool: 'emit_artifact' });
    activity(4, 'tool_call', { tool: 'query_hardware' });
    const entry = useAppStore.getState().subagentActivityByMessage['m-a']!;
    expect(entry[0].toolCalls.map((c: { name: string }) => c.name)).toEqual(['query_hardware', 'emit_artifact', 'query_hardware']);
  });

  it('多个专家同消息并存（按 agentId 聚合互不串扰）', () => {
    activity(1, 'dispatch_started');
    emit?.({
      event: 'agent.activity',
      data: {
        conversation_id: 'c-1',
        message_id: 'm-a',
        agent_id: 'calibration',
        phase: 'dispatch_started',
        seq: 2,
      },
    });
    activity(3, 'text_delta', { delta: 'A 输出' });
    emit?.({
      event: 'agent.activity',
      data: {
        conversation_id: 'c-1',
        message_id: 'm-a',
        agent_id: 'calibration',
        phase: 'text_delta',
        delta: 'C 输出',
        seq: 4,
      },
    });
    const entry = useAppStore.getState().subagentActivityByMessage['m-a']!;
    expect(entry).toHaveLength(2);
    expect(entry.find((e) => e.agentId === 'algorithm-designer')?.text).toBe('A 输出');
    expect(entry.find((e) => e.agentId === 'calibration')?.text).toBe('C 输出');
  });

  it('seq 乱序/重复事件被丢弃（乱序不污染增量拼接）', () => {
    activity(5, 'dispatch_started');
    activity(6, 'text_delta', { delta: '正确顺序' });
    activity(3, 'text_delta', { delta: '迟到旧包' }); // seq 回退 → 丢弃
    activity(6, 'text_delta', { delta: '重复 seq' }); // 与已见 seq 相等 → 丢弃
    activity(7, 'text_delta', { delta: '·新包' });
    const entry = useAppStore.getState().subagentActivityByMessage['m-a']!;
    expect(entry[0].text).toBe('正确顺序·新包');
  });

  it('artifact.created（未 completed）→ 插入流式消息临时 artifacts', () => {
    emit?.({
      event: 'message.delta',
      data: { conversation_id: 'c-1', message_id: 'm-a', delta: '合成中', seq: 1 },
    });
    emit?.({
      event: 'artifact.created',
      data: {
        conversation_id: 'c-1',
        message_id: 'm-a',
        artifact: { id: 'a-90', type: 'circuit', title: 'Ansatz', payload: { qubits: 2, operations: [] } },
      },
    });
    const streaming = useAppStore.getState().streamingByCid['c-1'];
    expect((streaming?.artifacts ?? []).map((a) => a.id)).toEqual(['a-90']);
    // 同 id 重复推送 → 去重
    emit?.({
      event: 'artifact.created',
      data: {
        conversation_id: 'c-1',
        message_id: 'm-a',
        artifact: { id: 'a-90', type: 'circuit', title: 'Ansatz', payload: { qubits: 2, operations: [] } },
      },
    });
    expect(useAppStore.getState().streamingByCid['c-1']?.artifacts).toHaveLength(1);
  });

  it('completed 用事件携带 artifacts 全量覆盖临时卡（不做双份）', () => {
    emit?.({
      event: 'message.delta',
      data: { conversation_id: 'c-1', message_id: 'm-a', delta: '合成中', seq: 1 },
    });
    const art: Artifact = { id: 'a-90', type: 'circuit', title: 'Ansatz', payload: null };
    emit?.({
      event: 'artifact.created',
      data: { conversation_id: 'c-1', message_id: 'm-a', artifact: art },
    });
    emit?.({
      event: 'message.completed',
      data: {
        conversation_id: 'c-1',
        message_id: 'm-a',
        artifacts: [art, { id: 'a-91', type: 'counts', title: '计数', payload: null }],
        reasoning: '',
      },
    });
    const s = useAppStore.getState();
    expect(s.streamingByCid['c-1']).toBeUndefined();
    const last = s.messagesByCid['c-1'][s.messagesByCid['c-1'].length - 1];
    expect(last.id).toBe('m-a');
    expect(last.artifacts.map((a) => a.id)).toEqual(['a-90', 'a-91']);
  });

  it('completed 之后再收到 artifact.created → 就地追加进已完成消息（去重）', () => {
    emit?.({
      event: 'message.completed',
      data: {
        conversation_id: 'c-1',
        message_id: 'm-a',
        artifacts: [{ id: 'a-1', type: 'circuit', title: 'x', payload: null }],
        reasoning: '',
      },
    });
    emit?.({
      event: 'artifact.created',
      data: {
        conversation_id: 'c-1',
        message_id: 'm-a',
        artifact: { id: 'a-2', type: 'counts', title: 'y', payload: null },
      },
    });
    let last = lastMessage();
    expect(last.artifacts.map((a) => a.id)).toEqual(['a-1', 'a-2']);
    emit?.({
      event: 'artifact.created',
      data: {
        conversation_id: 'c-1',
        message_id: 'm-a',
        artifact: { id: 'a-2', type: 'counts', title: 'y', payload: null },
      },
    });
    last = lastMessage();
    expect(last.artifacts).toHaveLength(2);
  });

  it('message.delta 同样受 seq 门控：乱序旧包不拼接', () => {
    emit?.({
      event: 'message.delta',
      data: { conversation_id: 'c-1', message_id: 'm-a', delta: '第一段', seq: 10 },
    });
    emit?.({
      event: 'message.delta',
      data: { conversation_id: 'c-1', message_id: 'm-a', delta: '旧包', seq: 9 },
    });
    expect(useAppStore.getState().streamingByCid['c-1']?.text).toBe('第一段');
  });

  it('completion 携带全文：实时增量全丢失时仍立即显示回答', () => {
    emit?.({
      event: 'message.completed',
      data: {
        conversation_id: 'c-1',
        message_id: 'm-recovered',
        content: '断线后从完成帧恢复的回答',
        artifacts: [],
        reasoning: '思考全文',
      },
    });
    const s = useAppStore.getState();
    expect(s.streamingByCid['c-1']).toBeUndefined();
    const last = s.messagesByCid['c-1'][s.messagesByCid['c-1'].length - 1];
    expect(last.id).toBe('m-recovered');
    expect(last.content).toBe('断线后从完成帧恢复的回答');
    expect(last.reasoning).toBe('思考全文');
  });

  it('断线后后端序号重置：新回答不再被旧 seq 游标丢弃', () => {
    emit?.({
      event: 'message.delta',
      data: { conversation_id: 'c-1', message_id: 'm-old', delta: '旧回答', seq: 20 },
    });
    emitStatus?.('offline');
    emitStatus?.('connecting');
    emit?.({
      event: 'message.delta',
      data: { conversation_id: 'c-1', message_id: 'm-new', delta: '重启后的新回答', seq: 1 },
    });
    const streaming = useAppStore.getState().streamingByCid['c-1'];
    expect(streaming?.messageId).toBe('m-new');
    expect(streaming?.text).toBe('重启后的新回答');
  });
});

/**
 * v1.4 全链（fakeApi 脚本注入）：发送消息 → agent.activity 聚合 +
 * artifact.created 流式插卡 → completed 收束（queue_position 演进经
 * task.updated 由同一脚本发射，行为语义与引擎版等价）。
 */
describe('v1.4 全链（专家工作区 + 流式插卡 + queue_position）', () => {
  let api: FakeApiClient;

  beforeEach(() => {
    vi.useFakeTimers();
    api = createFakeApi();
    api.setSendScript((ctx) => {
      const delta = (d: string) => ({
        event: 'message.delta',
        data: { conversation_id: ctx.cid, message_id: ctx.assistantMessageId, delta: d },
      } as never);
      const activityEvt = (phase: string, extra: Record<string, unknown> = {}) => ({
        event: 'agent.activity',
        data: {
          conversation_id: ctx.cid,
          message_id: ctx.assistantMessageId,
          agent_id: 'algorithm-designer',
          phase,
          ...extra,
        },
      } as never);
      const artifactEvt = (artifact: Artifact) => ({
        event: 'artifact.created',
        data: { conversation_id: ctx.cid, message_id: ctx.assistantMessageId, artifact },
      } as never);
      const circuit: Artifact = {
        id: 'a-1',
        type: 'circuit',
        title: 'Ansatz',
        payload: { qubits: 2, operations: [] },
      };
      // 时间轴（atMs 为相对延时，累计绝对时刻见注释）：
      // 50 started → 100 reasoning → 150 tool_call → 250 正文 delta →
      // 300/350/400 queue_position 3→2→1 → 500 artifact.created →
      // 600 运行帧(cloud_job_id) → 750 tool_call(emit_artifact) →
      // 900 dispatch_completed → 1200 message.completed
      return [
        { atMs: 50, run: (c) => c.emitConversation(activityEvt('dispatch_started')) },
        { atMs: 50, run: (c) => c.emitConversation(activityEvt('reasoning_delta', { delta: '分析…' })) },
        { atMs: 50, run: (c) => c.emitConversation(activityEvt('tool_call', { tool: 'query_hardware' })) },
        { atMs: 50, run: (c) => c.emitConversation(activityEvt('text_delta', { delta: '专家输出正文' })) },
        { atMs: 100, run: (c) => c.emitConversation(delta('正在合成线路')) },
        // quantum 步排队演进：queue_position 3 → 2 → 1
        { atMs: 50, run: (c) => c.emitGlobal({ event: 'task.updated', data: { task_id: 't-90', status: 'running', steps: [{ id: 's-q', name: '线路执行', kind: 'quantum', status: 'pending', queue_position: 3 } as never] } }) },
        { atMs: 50, run: (c) => c.emitGlobal({ event: 'task.updated', data: { task_id: 't-90', status: 'running', steps: [{ id: 's-q', name: '线路执行', kind: 'quantum', status: 'pending', queue_position: 2 } as never] } }) },
        { atMs: 50, run: (c) => c.emitGlobal({ event: 'task.updated', data: { task_id: 't-90', status: 'running', steps: [{ id: 's-q', name: '线路执行', kind: 'quantum', status: 'pending', queue_position: 1 } as never] } }) },
        // artifact.created 即时插卡（骨架态）
        { atMs: 100, run: (c) => c.emitConversation(artifactEvt(circuit)) },
        // 运行期：cloud_job_id 就位、queue_position 清空
        { atMs: 100, run: (c) => c.emitGlobal({ event: 'task.updated', data: { task_id: 't-90', status: 'running', steps: [{ id: 's-q', name: '线路执行', kind: 'quantum', status: 'running', cloud_job_id: 'job-1', circuit: { qubits: 2, operations: [] }, queue_position: null } as never] } }) },
        { atMs: 150, run: (c) => c.emitConversation(activityEvt('tool_call', { tool: 'emit_artifact' })) },
        { atMs: 150, run: (c) => c.emitConversation(activityEvt('dispatch_completed')) },
        {
          atMs: 300,
          run: (c) =>
            c.emitConversation({
              event: 'message.completed',
              data: {
                conversation_id: c.cid,
                message_id: c.assistantMessageId,
                reasoning: '分析…',
                artifacts: [
                  circuit,
                  { id: 'a-2', type: 'counts', title: '计数', payload: { shots: 8, qubits: 1, counts: { '0': 4, '1': 4 } } },
                ],
              },
            } as never),
        },
      ];
    });
    setApi(api);
    useAppStore.getState().resetForTest();
  });
  afterEach(() => {
    api.dispose();
    vi.useRealTimers();
  });

  it('脚本驱动：工作区聚合 + 流式临时卡 + queue_position 演进 + completed 收束', async () => {
    await useAppStore.getState().bootstrap();
    const cid = useAppStore.getState().activeConversationId!;
    void useAppStore.getState().sendMessage('请设计 VQE 线路');

    // 工作区运行中（0.45s）：正文流式 + activity 聚合（phase 未收束）+ 排队完成
    await vi.advanceTimersByTimeAsync(450);
    let s = useAppStore.getState();
    let streaming = s.streamingByCid[cid];
    expect(streaming).toBeDefined();
    expect((streaming?.text.length ?? 0)).toBeGreaterThan(0);
    let activities = s.subagentActivityByMessage[streaming!.messageId] ?? [];
    expect(activities.length).toBe(1);
    expect(activities[0].agentId).toBe('algorithm-designer');
    expect(activities[0].phase).not.toBe('dispatch_completed');
    expect(activities[0].text.length).toBeGreaterThan(0);
    expect(activities[0].toolCalls.map((c: { name: string }) => c.name)).toEqual(['query_hardware']);
    // queue_position 3 → 2 → 1 已全部推送
    const queued = s.tasks.find((t) => t.id === 't-90');
    expect(queued?.steps[0]?.queue_position).toBe(1);

    // artifact.created 到达（0.65s）：流式消息临时 artifacts 即时插卡（骨架态）
    await vi.advanceTimersByTimeAsync(200);
    s = useAppStore.getState();
    streaming = s.streamingByCid[cid];
    expect(streaming).toBeDefined();
    expect((streaming?.artifacts ?? []).map((a) => a.type)).toEqual(['circuit']);
    // 运行帧：cloud_job_id 就位、排队清空
    const running = useAppStore.getState().tasks.find((t) => t.id === 't-90');
    expect(running?.steps[0]?.status).toBe('running');
    expect(running?.steps[0]?.cloud_job_id).toBe('job-1');
    expect(running?.steps[0]?.queue_position).toBeNull();

    // 尾段（快进）：completed 收束 + artifacts 落库 + 工作区折叠态数据保留
    await vi.advanceTimersByTimeAsync(2_000);
    s = useAppStore.getState();
    expect(s.streamingByCid[cid]).toBeUndefined();
    const list = s.messagesByCid[cid];
    const last = list[list.length - 1];
    expect(last.role).toBe('assistant');
    expect(last.artifacts.map((a) => a.type).sort()).toEqual(['circuit', 'counts']);
    const done = s.subagentActivityByMessage[last.id] ?? [];
    expect(done[0]?.phase).toBe('dispatch_completed');
    expect(done[0]?.toolCalls.map((c: { name: string }) => c.name)).toContain('emit_artifact');
  });
});

describe('message.step 步骤时间线（v1.18）', () => {
  let api: FakeApiClient;

  beforeEach(() => {
    vi.useFakeTimers();
    api = createFakeApi();
    setApi(api);
    useAppStore.getState().resetForTest();
  });
  afterEach(() => {
    api.dispose();
    vi.useRealTimers();
  });

  it('message.step 增量按 index 累积；completed 的 steps 落到消息', async () => {
    api.setSendScript(() => [
      {
        atMs: 100,
        run: (c) =>
          c.emitConversation({
            event: 'message.step',
            data: {
              conversation_id: c.cid,
              message_id: c.assistantMessageId,
              index: 0,
              step: { kind: 'reasoning', content: '先想' },
            },
          } as never),
      },
      {
        atMs: 20,
        run: (c) =>
          c.emitConversation({
            event: 'message.step',
            data: {
              conversation_id: c.cid,
              message_id: c.assistantMessageId,
              index: 0,
              delta: '一下',
            },
          } as never),
      },
      {
        atMs: 30,
        run: (c) =>
          c.emitConversation({
            event: 'message.step',
            data: {
              conversation_id: c.cid,
              message_id: c.assistantMessageId,
              index: 1,
              step: {
                kind: 'tool',
                tool: 'query_hardware',
                arguments: '{}',
                status: 'running',
              },
            },
          } as never),
      },
      {
        atMs: 500,
        run: (c) =>
          c.emitConversation({
            event: 'message.completed',
            data: {
              conversation_id: c.cid,
              message_id: c.assistantMessageId,
              content: '完成',
              artifacts: [],
              reasoning: '先想一下',
              steps: [
                { kind: 'reasoning', content: '先想一下' },
                { kind: 'tool', tool: 'query_hardware', arguments: '{}', status: 'completed', result: 'ok' },
              ],
            },
          } as never),
      },
    ]);
    await useAppStore.getState().bootstrap();
    const cid = useAppStore.getState().activeConversationId!;
    const sendP = useAppStore.getState().sendMessage('测一个分子的能量');
    await vi.advanceTimersByTimeAsync(300);
    const streaming = useAppStore.getState().streamingByCid[cid];
    expect(streaming?.steps?.[0]?.content).toBe('先想一下');
    expect(streaming?.steps?.[1]?.tool).toBe('query_hardware');

    await vi.advanceTimersByTimeAsync(1_000);
    const s = useAppStore.getState();
    expect(s.streamingByCid[cid]).toBeUndefined();
    const msgs = s.messagesByCid[cid];
    const last = msgs[msgs.length - 1];
    expect(last.role).toBe('assistant');
    expect(last.steps?.map((x) => x.kind)).toEqual(['reasoning', 'tool']);
    await sendP;
  });
});

/** v1.19：流式对账不得把 202 预创建的占位消息（status=running）当成已完成。 */
describe('流式对账收束条件（v1.19 Message.status）', () => {
  let api: FakeApiClient;

  beforeEach(() => {
    vi.useFakeTimers();
    api = createFakeApi();
    setApi(api);
    useAppStore.getState().resetForTest();
  });
  afterEach(() => {
    api.dispose();
    vi.useRealTimers();
  });

  it('status=running 时轮询不收束流式态；completed 后才收束', async () => {
    await useAppStore.getState().bootstrap();
    const cid = useAppStore.getState().activeConversationId!;
    await useAppStore.getState().sendMessage('慢慢思考，别卡住');
    const mid = useAppStore.getState().streamingByCid[cid]!.messageId;

    let assistantStatus: 'running' | 'completed' = 'running';
    setApi({
      ...api,
      async getConversation(id: string) {
        const detail = await api.getConversation(id);
        return {
          ...detail,
          messages: [
            ...detail.messages,
            {
              id: mid,
              conversation_id: cid,
              role: 'assistant',
              content: '',
              agent_id: detail.agent_id,
              artifacts: [],
              status: assistantStatus,
              created_at: new Date().toISOString(),
            } as Message,
          ],
        };
      },
    });

    // 3s 兜底轮询命中：消息已在库里但仍在运行 → 必须保留流式态
    // （修复前会被 REST 详情替换成空消息，界面卡在「思考中」直到刷新）
    await vi.advanceTimersByTimeAsync(3_000);
    expect(useAppStore.getState().streamingByCid[cid]).toBeDefined();

    // 运行结束落库（status=completed）→ 下一轮轮询收束
    assistantStatus = 'completed';
    await vi.advanceTimersByTimeAsync(3_000);
    expect(useAppStore.getState().streamingByCid[cid]).toBeUndefined();
    expect(useAppStore.getState().messagesByCid[cid].some((m) => m.id === mid)).toBe(true);
  });
});

/** v1.20：确认闸门 SSE 事件 → pending 状态 → 回应 API → 清除。 */
describe('v1.20 确认闸门（confirmation.requested / resolved）', () => {
  let api: FakeApiClient;

  beforeEach(() => {
    vi.useFakeTimers();
    api = createFakeApi();
    setApi(api);
    useAppStore.getState().resetForTest();
  });
  afterEach(() => {
    api.dispose();
    vi.useRealTimers();
  });

  it('confirmation.requested 落到 pending；respondConfirmation 调 api 并清掉 pending', async () => {
    await useAppStore.getState().bootstrap();
    const cid = useAppStore.getState().activeConversationId!;
    api.emitConversation(cid, {
      event: 'confirmation.requested',
      data: {
        conversation_id: cid,
        message_id: 'm-1',
        confirmation_id: 'cf-1',
        question: '确认开始计算 H2 吗？',
        summary: 'H2 / sto-3g',
      },
    });
    const pending = useAppStore.getState().pendingConfirmationByCid[cid];
    expect(pending?.confirmationId).toBe('cf-1');
    expect(pending?.question).toBe('确认开始计算 H2 吗？');
    expect(pending?.summary).toBe('H2 / sto-3g');

    await useAppStore.getState().respondConfirmation(cid, 'confirm');
    expect(api.lastConfirmationCall).toEqual({
      cid,
      confirmationId: 'cf-1',
      decision: 'confirm',
    });
    expect(useAppStore.getState().pendingConfirmationByCid[cid]).toBeUndefined();
  });

  it('confirmation.resolved 清掉匹配的 pending（含 timeout 决定）', async () => {
    await useAppStore.getState().bootstrap();
    const cid = useAppStore.getState().activeConversationId!;
    api.emitConversation(cid, {
      event: 'confirmation.requested',
      data: {
        conversation_id: cid,
        message_id: 'm-1',
        confirmation_id: 'cf-9',
        question: '确认？',
      },
    });
    expect(useAppStore.getState().pendingConfirmationByCid[cid]?.confirmationId).toBe('cf-9');
    api.emitConversation(cid, {
      event: 'confirmation.resolved',
      data: {
        conversation_id: cid,
        message_id: 'm-1',
        confirmation_id: 'cf-9',
        decision: 'timeout',
      },
    });
    expect(useAppStore.getState().pendingConfirmationByCid[cid]).toBeUndefined();
  });

  it('respondConfirmation 失败 → confirmationError 且 pending 保留', async () => {
    await useAppStore.getState().bootstrap();
    const cid = useAppStore.getState().activeConversationId!;
    api.emitConversation(cid, {
      event: 'confirmation.requested',
      data: {
        conversation_id: cid,
        message_id: 'm-1',
        confirmation_id: 'cf-2',
        question: '确认？',
      },
    });
    setApi({
      ...api,
      async decideConfirmation() {
        throw new ApiError(500, 'boom', null);
      },
    });
    await useAppStore.getState().respondConfirmation(cid, 'cancel');
    expect(useAppStore.getState().confirmationError).toBeTruthy();
    expect(useAppStore.getState().pendingConfirmationByCid[cid]?.confirmationId).toBe('cf-2');
    expect(useAppStore.getState().confirmationSubmitting).toBe(false);
  });
});
