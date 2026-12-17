/**
 * ChatPanel.tsx —— 对话区容器（design.md §5，v1.1 增思考过程流式态）。
 *
 * 职责：
 *  - 居中流体列（max 900px，v1.42 放大；对齐豆包等主流对话页的阅读列宽）：消息流（分组规则：连续 assistant 为一组，
 *    组首带头像，角色切换处细分隔线）+ 流式消息（带闪烁光标）；
 *  - 流式期间：思考增量先于正文（契约 §7）——正文未到时显示
 *    「思考中…」微光标态；思考折叠块（ReasoningBlock）实时累加摘要；
 *    v1.13：主线程只渲染紧凑子代理调用行；完整子 Agent 轨迹经独立
 *    SubagentThreadDrawer 查看（agent.activity 聚合数据驱动）；
 *  - 新内容自动滚动到底部（用户主动上滚超过阈值时暂停跟随）；
 *  - 空态：无会话 / 无消息两种插画式文案（i18n）；
 *  - SSE error 事件 → 内联警示条（可清除；流自动重连无需手动重试）。
 * Props 契约：无 props（数据来自 useAppStore）。
 * 交互行为：输入区见 MessageInput；卡片展开见 ArtifactCard。
 */
import { useEffect, useRef, useState } from 'react';
import { useAppStore } from '../../store/appStore';
import { useUiStore } from '../../store/uiStore';
import type { Message } from '../../types/domain';
import { MessageBubble } from './MessageBubble';
import { ArtifactCard } from './ArtifactCard';
import { MarkdownContent } from './MarkdownContent';
import { MessageInput } from './MessageInput';
import { StreamingCursor } from './StreamingCursor';
import { ReasoningBlock } from './ReasoningBlock';
import { StepTimeline } from './StepTimeline';
import { ThinkingIndicator } from './ThinkingIndicator';
import { SubagentWorkspace } from './SubagentWorkspace';
import { SubagentThreadDrawer } from './SubagentThreadDrawer';
import { GpuCredentialDialog } from './GpuCredentialDialog';
import { ConfirmationPrompt } from './ConfirmationPrompt';
import { ChatHero } from './ChatHero';
import type { SubagentActivity } from '../../store/appStore';
import { MessageListSkeleton } from '../common/Skeletons';
import { useTranslate } from '../../i18n';

/** 用户上滚超过该像素值时停止自动跟随（避免打断回看）。 */
const FOLLOW_THRESHOLD_PX = 80;

/** 光标淡出驻留时长（略长于 --motion-fast，保证 120ms 过渡可见）。 */
const CURSOR_FADE_MS = 220;

export function ChatPanel(): JSX.Element {
  const t = useTranslate();
  const activeCid = useAppStore((s) => s.activeConversationId);
  const conversations = useAppStore((s) => s.conversations);
  const messagesByCid = useAppStore((s) => s.messagesByCid);
  const streamingByCid = useAppStore((s) => s.streamingByCid);
  const subagentActivityByMessage = useAppStore((s) => s.subagentActivityByMessage);
  const agents = useAppStore((s) => s.agents);
  const loadedCids = useAppStore((s) => s.loadedCids);
  const streamError = useAppStore((s) => s.streamError);
  const clearStreamError = useAppStore((s) => s.clearStreamError);
  const sendMessage = useAppStore((s) => s.sendMessage);
  const createConversation = useAppStore((s) => s.createConversation);
  const setConversationPanelOpen = useUiStore((s) => s.setConversationPanelOpen);

  const flowRef = useRef<HTMLDivElement | null>(null);
  const followRef = useRef(true);

  // 光标完成淡出：streaming → 无 streaming 的迁移瞬间短暂渲染 fading 光标
  const [cursorFading, setCursorFading] = useState(false);
  /** v1.57：对话顶栏通知弹层（暂无通知） */
  const [notifOpen, setNotifOpen] = useState(false);
  const prevStreamingId = useRef<string | null>(null);
  useEffect(() => {
    const currentId = streamingByCid[activeCid ?? '']?.messageId ?? null;
    const wasStreaming = prevStreamingId.current !== null;
    prevStreamingId.current = currentId;
    if (wasStreaming && currentId === null) {
      setCursorFading(true);
      const timer = setTimeout(() => setCursorFading(false), CURSOR_FADE_MS);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [streamingByCid, activeCid]);

  const conv = conversations.find((c) => c.id === activeCid) ?? null;
  const messages: Message[] = activeCid ? messagesByCid[activeCid] ?? [] : [];
  const streaming = activeCid ? streamingByCid[activeCid] : undefined;
  // v1.10 子线程抽屉状态：当前打开的 SubagentActivity（null=关闭）
  const [openThread, setOpenThread] = useState<SubagentActivity | null>(null);

  const messagesLoading =
    activeCid !== null && !loadedCids[activeCid] && !streaming;

  // v1.4 专家显示名解析（agents 注册表 → 原始 id 回退）
  const agentNameOf = (agentId: string): string =>
    agents.find((a) => a.id === agentId)?.name ?? agentId;
  const activitiesOf = (messageId: string | undefined) =>
    messageId ? subagentActivityByMessage[messageId] ?? [] : [];

  // 自动跟随：新消息/流式增量/专家工作区增量到达时滚到底（用户上滚则暂停）
  const streamedText = streaming?.text ?? '';
  const streamedReasoning = streaming?.reasoning ?? '';
  const streamingActivities = activitiesOf(streaming?.messageId);
  useEffect(() => {
    const el = flowRef.current;
    if (!el || !followRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, streamedText, streamedReasoning, streaming?.steps, streamingActivities, activeCid]);

  const handleScroll = (): void => {
    const el = flowRef.current;
    if (!el) return;
    followRef.current =
      el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_THRESHOLD_PX;
  };

  const heroMode = activeCid === null;

  return (
    <section className="chat-panel" data-testid="chat-panel" aria-label={t('chat.aria')}>
        {/* v1.57：对话区顶栏（左：全部 Agent；中：会话标题；右：搜索 / 通知 / + 新对话） */}
        <header className="chat-topbar" data-testid="chat-topbar">
          <span className="chat-topbar__left">
            <button type="button" className="chat-topbar__agents" data-testid="chat-topbar-agents">
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                <rect x="2" y="2" width="5" height="5" rx="1.2" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
                <rect x="9" y="2" width="5" height="5" rx="1.2" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
                <rect x="2" y="9" width="5" height="5" rx="1.2" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
                <rect x="9" y="9" width="5" height="5" rx="1.2" fill="none" strokeWidth="1.3" className="svg-stroke-current" />
              </svg>
              <span className="truncate">{t('chat.topbar.allAgents')}</span>
              <span className="chat-topbar__chev" aria-hidden="true">⌄</span>
            </button>
          </span>
          <span className="chat-topbar__title truncate" data-testid="chat-topbar-title">
            {conv && conv.title.trim().length > 0 ? conv.title : t('nav.overview')}
          </span>
          <span className="chat-topbar__right">
            <button
              type="button"
              className="chat-topbar__icon"
              data-testid="chat-topbar-search"
              aria-label={t('chat.topbar.search')}
              title={t('chat.topbar.search')}
              onClick={() => {
                setConversationPanelOpen(true);
                requestAnimationFrame(() => {
                  const el = document.getElementById('conversation-search') as HTMLInputElement | null;
                  el?.focus();
                });
              }}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="7" cy="7" r="4.6" fill="none" strokeWidth="1.4" className="svg-stroke-current" />
                <line x1="10.5" y1="10.5" x2="14" y2="14" strokeWidth="1.4" strokeLinecap="round" className="svg-stroke-current" />
              </svg>
            </button>
            <button
              type="button"
              className="chat-topbar__icon"
              data-testid="chat-topbar-notifications"
              aria-label={t('chat.topbar.notifications')}
              title={t('chat.topbar.notifications')}
              onClick={() => setNotifOpen((v) => !v)}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d="M8 2a4 4 0 0 0-4 4v2.2L2.8 11h10.4L12 8.2V6a4 4 0 0 0-4-4z"
                  fill="none"
                  strokeWidth="1.4"
                  strokeLinejoin="round"
                  className="svg-stroke-current"
                />
                <path d="M6.4 12.6a1.8 1.8 0 0 0 3.2 0" fill="none" strokeWidth="1.4" className="svg-stroke-current" />
              </svg>
            </button>
            {notifOpen ? (
              <div className="chat-topbar__notif" data-testid="chat-topbar-notif-pop">
                {t('chat.topbar.noNotifications')}
              </div>
            ) : null}
            <button
              type="button"
              className="btn btn--primary btn--sm"
              data-testid="hero-new-chat-top"
              onClick={() => void createConversation()}
            >
              + {t('hero.newChatShort')}
            </button>
          </span>
        </header>
      <div className="chat-panel__inner">
        {streamError ? (
          <div className="error-bar chat-panel__error" role="alert">
            <span className="truncate">{streamError}</span>
            <button type="button" className="btn btn--sm" onClick={clearStreamError}>
              {t('chat.error.clear')}
            </button>
          </div>
        ) : null}

        <div
          className="message-flow"
          data-testid="message-flow"
          ref={flowRef}
          onScroll={handleScroll}
        >
          {activeCid === null ? (
            <ChatHero
              onNewChat={() => void createConversation()}
              onViewHistory={() => setConversationPanelOpen(true)}
            />
          ) : messagesLoading ? (
            <MessageListSkeleton count={2} />
          ) : messages.length === 0 && !streaming ? (
            <div className="empty-state">
              <p className="empty-state__title">{t('chat.emptyMsg.title')}</p>
              <p className="empty-state__hint">
                {t('chat.emptyMsg.hint', {
                  // 标题为空时不拼接分隔点，避免出现「让 · Agent」的孤立点
                  scope: conv && conv.title.length > 0 ? `${conv.title} · ` : '',
                })}
              </p>
            </div>
          ) : (
            <>
              {messages.map((message, i) => (
                <MessageBubble
                  key={message.id}
                  message={message}
                  activities={activitiesOf(message.id)}
                  agentNameOf={agentNameOf}
                  onOpenThread={(activity) => setOpenThread(activity)}
                  showAvatar={
                    message.role === 'assistant' && messages[i - 1]?.role !== 'assistant'
                  }
                  separator={i > 0 && messages[i - 1].role !== message.role}
                />
              ))}
              {streaming ? (
                <div className="message message--assistant message--streaming">
                  <span className="message__avatar" aria-hidden="true">
                    Q
                  </span>
                  <div className="message__body">
                    {streaming.steps && streaming.steps.length > 0 ? (
                      <StepTimeline steps={streaming.steps} active agentNameOf={agentNameOf} />
                    ) : streaming.reasoning ? (
                      <ReasoningBlock
                        reasoning={streaming.reasoning}
                        active={streaming.text.length === 0}
                      />
                    ) : null}
                    {activitiesOf(streaming.messageId).map((activity) => (
                      <SubagentWorkspace
                        key={activity?.agentId ?? 'unknown'}
                        activity={activity}
                        agentName={agentNameOf(activity?.agentId ?? '')}
                        onOpenThread={() => setOpenThread(activity)}
                      />
                    ))}
                    <div className="message__text">
                      {streaming.text.length > 0 ? (
                        // v1.5：流式正文同样走 Markdown 管线；截断/未闭合语法
                        // 由 MarkdownContent 边界兜底，不得崩溃
                        <MarkdownContent content={streaming.text} />
                      ) : (
                        <ThinkingIndicator label={t('reasoning.thinking')} />
                      )}
                      <StreamingCursor />
                    </div>
                    {(streaming.artifacts ?? []).length > 0 ? (
                      <div className="message__artifacts">
                        {(streaming.artifacts ?? []).map((artifact, i) => (
                          <ArtifactCard
                            key={typeof artifact?.id === 'string' ? artifact.id : `stream-artifact-${i}`}
                            artifact={artifact}
                            streaming
                          />
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
              {cursorFading && !streaming && messages.length > 0 ? (
                <div className="message-cursor-fade" aria-hidden="true">
                  <StreamingCursor fading />
                </div>
              ) : null}
            </>
          )}
        </div>

        {/* v1.20：确认闸门——Agent 停下来等用户「确认 / 取消」 */}
        <ConfirmationPrompt />

        {heroMode ? null : (
          <MessageInput
            onSend={(text, attachments) => {
              followRef.current = true;
              void sendMessage(text, {
                attachmentIds: attachments.map((a) => a.id),
                attachments,
              });
            }}
          />
        )}
      </div>
          {/* v1.10 子 Agent 完整线程抽屉（点击工作区卡片打开） */}
      <SubagentThreadDrawer
        activity={openThread}
        agentName={openThread ? agentNameOf(openThread.agentId) : ''}
        onClose={() => setOpenThread(null)}
      />
      <GpuCredentialDialog />
    </section>
  );
}
