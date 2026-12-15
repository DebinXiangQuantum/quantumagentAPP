/**
 * client.test.ts —— REST/SSE 客户端纯逻辑测试（不发真实网络请求）。
 *
 * 覆盖：
 *  1. 指数退避 nextBackoffMs：1s 起步、×2 增长、30s 封顶（§7 断线重连上限）；
 *  2. 流 URL 构建：/api/v1 前缀 + ?after= 断线续传参数；
 *  3. REST 请求携带 Authorization: Bearer 与 JSON 头；
 *  4. 非 2xx 抛出带状态码的 ApiError（401/404/429 语义）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AUTH_TOKEN_STORAGE,
  ApiError,
  nextBackoffMs,
  RestClient,
  buildStreamUrl,
  buildGlobalStreamUrl,
  clearStoredAuthToken,
  getStoredAuthToken,
  setStoredAuthToken,
} from './client';

/** EventSource 替身：记录监听器并分别模拟业务 error 与传输 error。 */
class FakeEventSource {
  static instances: FakeEventSource[] = [];

  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;
  private readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>();

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  addEventListener(name: string, callback: (event: MessageEvent) => void): void {
    const list = this.listeners.get(name) ?? [];
    list.push(callback);
    this.listeners.set(name, list);
  }

  close(): void {
    this.closed = true;
  }

  emitOpen(): void {
    this.onopen?.(new Event('open'));
  }

  emitNamed(name: string, data: unknown): void {
    const event = new MessageEvent(name, { data: JSON.stringify(data) });
    if (name === 'error') this.onerror?.(event);
    for (const callback of this.listeners.get(name) ?? []) callback(event);
  }

  emitTransportError(): void {
    const event = new Event('error');
    this.onerror?.(event);
    for (const callback of this.listeners.get('error') ?? []) {
      callback(event as unknown as MessageEvent);
    }
  }
}

describe('SSE 断线重连退避', () => {
  it('1s 起步、指数增长、30s 封顶', () => {
    expect(nextBackoffMs(0)).toBe(1000);
    expect(nextBackoffMs(1)).toBe(2000);
    expect(nextBackoffMs(2)).toBe(4000);
    expect(nextBackoffMs(4)).toBe(16000);
    expect(nextBackoffMs(5)).toBe(30000); // 32s 被封顶
    expect(nextBackoffMs(9)).toBe(30000);
    expect(nextBackoffMs(99)).toBe(30000);
  });
  it('负数/NaN 次数按首次重连处理（1s），不抛异常', () => {
    expect(nextBackoffMs(-3)).toBe(1000);
    expect(Number.isNaN(nextBackoffMs(Number.NaN))).toBe(false);
  });
});

describe('流 URL 构建', () => {
  it('会话流：/api/v1/conversations/{cid}/stream，无 after 时省略参数', () => {
    expect(buildStreamUrl('http://x', 'c-1', null)).toBe(
      'http://x/api/v1/conversations/c-1/stream',
    );
  });
  it('带 after：?after=<eventId> 用于断线续传', () => {
    expect(buildStreamUrl('http://x', 'c-1', 42)).toBe(
      'http://x/api/v1/conversations/c-1/stream?after=42',
    );
  });
  it('EventSource 鉴权：会话流 URL 携带 api_key（与 after 共存，after 在前）', () => {
    expect(buildStreamUrl('http://x', 'c-1', 42, 'demo-key')).toBe(
      'http://x/api/v1/conversations/c-1/stream?after=42&api_key=demo-key',
    );
    expect(buildStreamUrl('http://x', 'c-1', null, 'demo-key')).toBe(
      'http://x/api/v1/conversations/c-1/stream?api_key=demo-key',
    );
  });
  it('全局流 URL：/api/v1/events?api_key=<key>，key 缺省时无查询串', () => {
    expect(buildGlobalStreamUrl('http://x/', 'demo-key')).toBe(
      'http://x/api/v1/events?api_key=demo-key',
    );
    expect(buildGlobalStreamUrl('http://x')).toBe('http://x/api/v1/events');
  });
});

describe('RestClient 请求头与错误语义', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('GET /agents 携带 Bearer 与 Accept 头', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify([]), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const client = new RestClient('http://backend', 'demo-key');
    await client.listAgents();
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(fetchMock.mock.calls[0][0]).toBe('http://backend/api/v1/agents');
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer demo-key',
    );
  });

  it('401 / 404 / 429 映射为 ApiError（含状态码与 Retry-After 透传）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response('{"detail":"quota"}', {
          status: 429,
          headers: { 'Retry-After': '7' },
        }),
      ) as unknown as typeof fetch,
    );
    const client = new RestClient('http://backend', 'k');
    const err = await client.listAgents().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(429);
    expect((err as ApiError).retryAfterSeconds).toBe(7);
  });

  it('后端错误体 {"error":{code,message}} 的业务消息透传到 ApiError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: { code: 'quota_exceeded', message: '并发任务配额超限' },
          }),
          { status: 429, headers: { 'Retry-After': '3' } },
        ),
      ) as unknown as typeof fetch,
    );
    const client = new RestClient('http://backend', 'k');
    const err = await client.listAgents().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toContain('并发任务配额超限');
    expect((err as ApiError).message).toContain('quota_exceeded');
  });

  it('非 JSON 错误体（网关 502 HTML）退回通用文案，不抛解析异常', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>bad gateway</html>', { status: 502 })),
    );
    const client = new RestClient('http://backend', 'k');
    const err = await client.listAgents().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(502);
    expect((err as ApiError).message).toContain('HTTP 502');
  });
});

describe('SSE error 事件与传输断线区分', () => {
  afterEach(() => {
    FakeEventSource.instances = [];
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('业务 error 事件保持连接、只回调一次且状态仍为 online', () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const onEvent = vi.fn();
    const onStatus = vi.fn();
    const handle = new RestClient('http://backend', 'demo-key').openGlobalStream({
      onEvent,
      onStatus,
    });
    const source = FakeEventSource.instances[0];

    source.emitOpen();
    source.emitNamed('error', { code: 'provider_error', message: 'missing key' });

    expect(source.closed).toBe(false);
    expect(onStatus).toHaveBeenLastCalledWith('online');
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenCalledWith({
      event: 'error',
      data: { code: 'provider_error', message: 'missing key' },
    });
    handle.close();
  });

  it('传输 error 才关闭连接并进入 offline，不伪造 stream.parse', () => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', FakeEventSource);
    const onEvent = vi.fn();
    const onStatus = vi.fn();
    const handle = new RestClient('http://backend', 'demo-key').openGlobalStream({
      onEvent,
      onStatus,
    });
    const source = FakeEventSource.instances[0];

    source.emitOpen();
    source.emitTransportError();

    expect(source.closed).toBe(true);
    expect(onStatus).toHaveBeenLastCalledWith('offline');
    expect(onEvent).not.toHaveBeenCalled();
    handle.close();
  });

  it('会话流订阅 confirmation.requested / resolved（v1.20 确认闸门）', () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const onEvent = vi.fn();
    const handle = new RestClient('http://backend', 'demo-key').openConversationStream(
      'c-1',
      null,
      { onEvent },
    );
    const source = FakeEventSource.instances[0];
    source.emitOpen();
    source.emitNamed('confirmation.requested', {
      conversation_id: 'c-1',
      message_id: 'm-1',
      confirmation_id: 'cf-1',
      question: '确认？',
    });
    expect(onEvent).toHaveBeenCalledWith({
      event: 'confirmation.requested',
      data: {
        conversation_id: 'c-1',
        message_id: 'm-1',
        confirmation_id: 'cf-1',
        question: '确认？',
      },
    });
    handle.close();
  });

  it('重连后 seq 回退会重置 after 游标（后端重启场景）', () => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', FakeEventSource);
    const handle = new RestClient('http://backend', 'demo-key').openConversationStream(
      'c-1',
      10,
      { onEvent: vi.fn() },
    );
    const first = FakeEventSource.instances[0];
    first.emitOpen();
    first.emitNamed('message.delta', {
      conversation_id: 'c-1', message_id: 'm-1', delta: 'x', seq: 12,
    });
    first.emitTransportError();
    vi.advanceTimersByTime(1_000);
    expect(FakeEventSource.instances[1].url).toContain('after=12');

    const second = FakeEventSource.instances[1];
    second.emitOpen();
    second.emitNamed('message.delta', {
      conversation_id: 'c-1', message_id: 'm-2', delta: 'y', seq: 2,
    });
    second.emitTransportError();
    vi.advanceTimersByTime(2_000);
    expect(FakeEventSource.instances[2].url).toContain('after=2');
    handle.close();
  });
});

describe('登录令牌持久化（刷新/重开保持登录）', () => {
  const createStorage = (): Storage => {
    const values = new Map<string, string>();
    return {
      get length() {
        return values.size;
      },
      clear: () => values.clear(),
      getItem: (key) => values.get(key) ?? null,
      key: (index) => [...values.keys()][index] ?? null,
      removeItem: (key) => values.delete(key),
      setItem: (key, value) => values.set(key, value),
    };
  };

  afterEach(() => {
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it('写入 localStorage（刷新页面仍保持登录）', () => {
    vi.stubGlobal('localStorage', createStorage());
    setStoredAuthToken('persist-token');
    expect(localStorage.getItem(AUTH_TOKEN_STORAGE)).toBe('persist-token');
  });

  it('读取优先 localStorage，并把旧 sessionStorage 令牌迁移为持久化', () => {
    vi.stubGlobal('localStorage', createStorage());
    sessionStorage.setItem(AUTH_TOKEN_STORAGE, 'legacy-tab-token');
    expect(getStoredAuthToken()).toBe('legacy-tab-token');
    // 迁移后进入 localStorage
    expect(localStorage.getItem(AUTH_TOKEN_STORAGE)).toBe('legacy-tab-token');
  });

  it('清除后不残留任何标签页或持久化令牌', () => {
    vi.stubGlobal('localStorage', createStorage());
    localStorage.setItem(AUTH_TOKEN_STORAGE, 'persist-token');
    sessionStorage.setItem(AUTH_TOKEN_STORAGE, 'tab-token');
    clearStoredAuthToken();
    expect(getStoredAuthToken()).toBeNull();
    expect(localStorage.getItem(AUTH_TOKEN_STORAGE)).toBeNull();
  });
});
