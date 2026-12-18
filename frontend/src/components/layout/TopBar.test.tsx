/**
 * TopBar.test.tsx —— v1.2/v1.3 顶栏改造测试（design.md §5）。
 *
 * 覆盖：
 *  1. v1.3 迁出：模型/思考选择器不在顶栏（移入 composer，见 MessageInput.test）；
 *  2. v1.2 常驻外观控件：主题三档分段图标（aria-pressed 即时切换 <html
 *     data-theme>）+ 语言下拉（三选即时生效）；
 *  3. 租户徽标含角色：admin 显示「管理员」徽标；user 不显示；
 *  4. SSE 连接灯与产品名保留。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { TopBar } from './TopBar';
import { useAppStore } from '../../store/appStore';
import { useUiStore } from '../../store/uiStore';
import { setApi } from '../../api';
import { createFakeApi } from '../../test/fakeApi';

const TENANT_ADMIN = {
  id: 'demo',
  name: 'Demo 租户',
  enabled: true,
  role: 'admin' as const,
  usage: { active_tasks: 0, messages_today: 0 },
  quota: { max_concurrent_tasks: 2, max_messages_per_day: 1000 },
};

describe('TopBar（v1.2 外观控件 + 租户角色；v1.3 移出模型/思考）', () => {
  beforeEach(() => {
    useUiStore.getState().resetForTest();
    useAppStore.getState().resetForTest();
    useAppStore.setState({
      tenant: TENANT_ADMIN,
      modelChannels: [
        { ref: 'glm-5.3', provider: 'openai', model: 'glm-5.3', has_api_key: true, default_thinking: 'max' },
      ],
      currentModelRef: 'glm-5.3',
      currentThinkingLevel: 'max',
    });
  });

  it('模型/思考选择器已从顶栏移除（迁入 composer 工具条）', () => {
    render(<TopBar />);
    expect(screen.queryByTestId('topbar-model')).toBeNull();
    expect(screen.queryByTestId('topbar-thinking')).toBeNull();
    expect(screen.queryByTestId('composer-model')).toBeNull();
    expect(screen.queryByRole('combobox', { name: /当前模型/ })).toBeNull();
  });

  it('外观控件：主题三档分段图标即时切换 + 语言下拉三选', () => {
    render(<TopBar />);
    // v1.23：默认浅色主题
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    act(() => {
      fireEvent.click(screen.getByTestId('topbar-theme-dark'));
    });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(screen.getByTestId('topbar-theme-dark')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('topbar-theme-light')).toHaveAttribute('aria-pressed', 'false');

    const lang = screen.getByTestId('topbar-language') as HTMLSelectElement;
    expect(Array.from(lang.options).map((o) => o.value)).toEqual(['zh', 'en', 'ja']);
    act(() => {
      fireEvent.change(lang, { target: { value: 'en' } });
    });
    expect(useUiStore.getState().language).toBe('en');
    expect(localStorage.getItem('qap.language')).toBe('en');
  });

  it('v1.56：顶栏不再显示用户名/退出、租户编号徽标、SSE 连接灯（收进左下角用户菜单）', () => {
    render(<TopBar />);
    expect(screen.queryByTestId('auth-user')).toBeNull();
    expect(screen.queryByTestId('tenant-badge')).toBeNull();
    expect(screen.queryByTestId('tenant-role-badge')).toBeNull();
    expect(screen.queryByTestId('conn-light')).toBeNull();
    expect(screen.queryByText('退出')).toBeNull();
  });

  it('v1.63：顶栏不再重复产品名（已移到左侧工作区名）', () => {
    render(<TopBar />);
    expect(screen.queryByText('QuantumAgent · 异构量子智能体平台')).toBeNull();
  });

  it('v1.24：顶栏不再重复左侧导航入口（分子画板 / 设置 / 积分 / 轨迹）', () => {
    render(<TopBar />);
    expect(screen.queryByTestId('open-studio')).toBeNull();
    expect(screen.queryByTestId('open-settings-topbar')).toBeNull();
    expect(screen.queryByTestId('open-credits')).toBeNull();
    expect(screen.queryByTestId('open-trajectories')).toBeNull();
  });
});

describe('v1.58 顶栏合并原 chat-topbar 控件（一条顶栏）', () => {
  it('同一行：搜索 / 通知（点开出弹层）/ + 新对话；不再有独立 chat-topbar（v1.64 删「全部 Agent」）', () => {
    render(<TopBar />);
    expect(screen.queryByTestId('chat-topbar-agents')).toBeNull();
    expect(screen.getByTestId('chat-topbar-search')).toBeInTheDocument();
    expect(screen.getByTestId('hero-new-chat-top')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-topbar-notif-pop')).toBeNull();
    act(() => {
      fireEvent.click(screen.getByTestId('chat-topbar-notifications'));
    });
    expect(screen.getByTestId('chat-topbar-notif-pop')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-topbar')).toBeNull();
  });
});

describe('v1.59 顶栏对话专属操作随页面变化', () => {
  it('非对话页（如设置）只隐藏 全部 Agent / + 新对话；主题 / 语言仍在', () => {
    useUiStore.setState({ settingsOpen: true });
    render(<TopBar />);
    expect(screen.queryByTestId('chat-topbar-agents')).toBeNull();
    expect(screen.queryByTestId('hero-new-chat-top')).toBeNull();
    expect(screen.getByTestId('topbar-theme-light')).toBeInTheDocument();
    expect(screen.getByTestId('topbar-language')).toBeInTheDocument();
  });

  it('回到对话页又显示这些按钮', () => {
    useUiStore.setState({ settingsOpen: false });
    render(<TopBar />);
    expect(screen.getByTestId('hero-new-chat-top')).toBeInTheDocument();
  });
});

describe('v1.69 轨迹页顶栏刷新图标', () => {
  it('非轨迹页不显示；轨迹页显示，点击自增 trajRefreshNonce', () => {
    const first = render(<TopBar />);
    expect(screen.queryByTestId('topbar-trajectories-refresh')).toBeNull();
    first.unmount();
    useUiStore.setState({ trajectoriesOpen: true });
    render(<TopBar />);
    const btn = screen.getByTestId('topbar-trajectories-refresh');
    const before = useUiStore.getState().trajRefreshNonce;
    act(() => {
      fireEvent.click(btn);
    });
    expect(useUiStore.getState().trajRefreshNonce).toBe(before + 1);
    useUiStore.setState({ trajectoriesOpen: false });
  });
});

describe('v1.62 会话列表收纳按钮并入顶栏图标组', () => {
  it('对话页：按钮按 conversationPanelOpen 高亮，点击切换开合', () => {
    useUiStore.setState({ conversationPanelOpen: true });
    render(<TopBar />);
    const btn = screen.getByTestId('chat-topbar-conversation-toggle');
    expect(btn).toHaveAttribute('aria-pressed', 'true');
    act(() => {
      fireEvent.click(btn);
    });
    expect(useUiStore.getState().conversationPanelOpen).toBe(false);
    expect(btn).toHaveAttribute('aria-pressed', 'false');
    act(() => {
      fireEvent.click(btn);
    });
    expect(useUiStore.getState().conversationPanelOpen).toBe(true);
  });

  it('非对话页（设置）不显示该按钮', () => {
    useUiStore.setState({ settingsOpen: true });
    render(<TopBar />);
    expect(screen.queryByTestId('chat-topbar-conversation-toggle')).toBeNull();
  });
});

describe('v1.61 全局搜索 / 通知（每个页面都有）', () => {
  it('设置页也显示 搜索 / 通知 按钮', () => {
    useUiStore.setState({ settingsOpen: true });
    render(<TopBar />);
    expect(screen.getByTestId('chat-topbar-search')).toBeInTheDocument();
    expect(screen.getByTestId('chat-topbar-notifications')).toBeInTheDocument();
  });

  it('点搜索 → 打开全局命令面板', () => {
    render(<TopBar />);
    expect(screen.queryByTestId('command-palette')).toBeNull();
    act(() => {
      fireEvent.click(screen.getByTestId('chat-topbar-search'));
    });
    expect(screen.getByTestId('command-palette')).toBeInTheDocument();
    expect(screen.getByTestId('cmd-search-input')).toBeInTheDocument();
  });

  it('点通知 → 弹层显示积分余额与最近积分变动', async () => {
    const api = createFakeApi();
    const base = await api.getMyCredits();
    vi.spyOn(api, 'getMyCredits').mockResolvedValue({
      ...base,
      balance: 12.5,
      ledger: [
        { id: 'l1', ts: '2026-12-17T15:42:00Z', kind: 'chat', amount: -0.5, balance_after: 12.5 },
      ],
    });
    setApi(api);
    render(<TopBar />);
    act(() => {
      fireEvent.click(screen.getByTestId('chat-topbar-notifications'));
    });
    expect(screen.getByTestId('chat-topbar-notif-pop')).toBeInTheDocument();
    expect(await screen.findByText('积分消耗')).toBeInTheDocument();
    expect(screen.getByText('当前积分余额：12.5')).toBeInTheDocument();
    api.dispose();
  });
});

describe('分子画板动作并入平台顶栏', () => {
  it('非画板页不显示上传 / 下载 / 发给 Agent 图标', () => {
    render(<TopBar />);
    expect(screen.queryByTestId('studio-upload')).toBeNull();
    expect(screen.queryByTestId('studio-download')).toBeNull();
    expect(screen.queryByTestId('studio-send-to-chat')).toBeNull();
  });

  it('画板页三个动作与搜索同为 topbar__icon，点击调用注册动作', () => {
    const openUpload = vi.fn();
    const send = vi.fn();
    useUiStore.setState({
      studioOpen: true,
      studioOps: {
        canUpload: true,
        canDownload: false,
        canSend: true,
        busy: false,
        openUpload,
        send,
      },
    });
    render(<TopBar />);
    const upload = screen.getByTestId('studio-upload');
    const download = screen.getByTestId('studio-download');
    const sendBtn = screen.getByTestId('studio-send-to-chat');
    for (const btn of [upload, download, sendBtn, screen.getByTestId('chat-topbar-search')]) {
      expect(btn).toHaveClass('topbar__icon');
    }
    expect(download).toBeDisabled();
    fireEvent.click(upload);
    fireEvent.click(sendBtn);
    expect(openUpload).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
