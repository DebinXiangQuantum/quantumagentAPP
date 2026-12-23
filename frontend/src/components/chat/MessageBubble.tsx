/**
 * MessageBubble.tsx —— 单条消息气泡（design.md §5，v1.1 增思考过程）。
 *
 * 职责：
 *  - 用户：右对齐、--bg-elevated 底色圆角气泡；§5.2 v1.3 附件条内嵌气泡
 *    （复用 AttachmentStrip：image 缩略图 / 文件卡，只读无移除）；
 *  - 助手：左对齐、无底色，组首条带头像（Q 标识），正文经 Markdown 管线
 *    渲染（v1.5：MarkdownContent——GFM 表格 + KaTeX 公式，见 §6.1）；
 *    消息顶部渲染「思考过程」折叠块（message.reasoning 非空时，见
 *    ReasoningBlock——默认收起、摘要 + chevron、展开 240px 滚动）；
 *    v1.13：思考块之后渲染紧凑子代理调用行（activities 非空时，每个
 *    dispatch 过的子 Agent 一行），完整轨迹交给独立子线程抽屉；
 *  - 时间戳：HH:MM（等宽、faint），随气泡对齐（视觉评审补充：会话流
 *    缺乏时间锚点会显得"漂浮"）；
 *  - 助手 artifacts：通栏卡片列表（ArtifactCard）。
 * Props 契约：
 *  - message：Message 契约（畸形字段按空串/空数组降级，不崩溃）；
 *  - activities?: SubagentActivity[]（v1.4 专家工作区数据；缺省不渲染）；
 *  - agentNameOf?: (agentId) => 显示名（缺省回退原始 id）；
 *  - showAvatar：助手组首条为 true；
 *  - separator：角色组切换处为 true（渲染细分隔线）。
 */
import type { Message } from '../../types/domain';
import { formatHM } from '../../utils/format';
import { getApi } from '../../api';
import type { SubagentActivity } from '../../store/appStore';
import { ArtifactCard } from './ArtifactCard';
import { linkResult } from '../molecule-studio/utils/history';
import { AttachmentStrip } from './AttachmentStrip';
import { MarkdownContent } from './MarkdownContent';
import { ReasoningBlock } from './ReasoningBlock';
import { StepTimeline } from './StepTimeline';
import { SubagentWorkspace } from './SubagentWorkspace';

/** 附件只读渲染的 image src 集合（image → attachmentRawUrl；其余走文件卡）。 */
function imageUrlsOf(attachments: Message['attachments']): Record<string, string> {
  const out: Record<string, string> = {};
  for (const att of attachments ?? []) {
    if (att && att.kind === 'image') out[att.id] = getApi().attachmentRawUrl(att.id);
  }
  return out;
}

export function MessageBubble(props: {
  message: Message;
  activities?: SubagentActivity[];
  /** v1.10 打开子线程抽屉（由 ChatPanel 管理状态） */
  onOpenThread?: (activity: SubagentActivity) => void;
  agentNameOf?: (agentId: string) => string;
  showAvatar?: boolean;
  separator?: boolean;
}): JSX.Element {
  const { message, showAvatar = false, separator = false } = props;
  const content = typeof message.content === 'string' ? message.content : '';
  const reasoning = typeof message.reasoning === 'string' ? message.reasoning : '';
  const artifacts = Array.isArray(message.artifacts) ? message.artifacts : [];
  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  const steps = Array.isArray(message.steps) ? message.steps : [];
  const activities = Array.isArray(props.activities) ? props.activities : [];
  // 畸形 created_at → '—'，时间戳仍占位保持行距稳定（防御式，不崩溃）
  const time = formatHM(message.created_at);

  if (message.role === 'user') {
    return (
      <>
        {separator ? <div className="message-group-sep" role="separator" /> : null}
        <div className="message message--user">
          <div className="message__stack">
            <div className="message__bubble">
              {attachments.length > 0 ? (
                <AttachmentStrip items={attachments} imageUrls={imageUrlsOf(attachments)} />
              ) : null}
              {/* v1.5：用户气泡同样走 Markdown 管线（design.md §6.1） */}
              <MarkdownContent content={content} />
            </div>
            <time className="message__time mono" dateTime={message.created_at || undefined}>
              {time}
            </time>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      {separator ? <div className="message-group-sep" role="separator" /> : null}
      <div className="message message--assistant">
        {showAvatar ? (
          <span className="message__avatar" aria-hidden="true">
            Q
          </span>
        ) : (
          <span className="message__avatar message__avatar--ghost" aria-hidden="true" />
        )}
        <div className="message__body">
          {steps.length > 0 ? (
            <StepTimeline steps={steps} agentNameOf={props.agentNameOf} />
          ) : reasoning.length > 0 ? (
            <ReasoningBlock reasoning={reasoning} />
          ) : null}
          {activities.length > 0
            ? activities.map((activity) => (
                <SubagentWorkspace
                  key={activity?.agentId ?? 'unknown'}
                  activity={activity}
                  onOpenThread={props.onOpenThread ? () => props.onOpenThread!(activity) : undefined}
                  agentName={props.agentNameOf?.(activity?.agentId ?? '')}
                />
              ))
            : null}
          {/* v1.5：助手正文经 Markdown 管线渲染（标题/列表/表格/公式） */}
          <div className="message__text">
            <MarkdownContent content={content} />
          </div>
          {artifacts.length > 0 ? (
            <div className="message__artifacts">
              {artifacts.map((artifact, i) => (
                <ArtifactCard
                  key={typeof artifact?.id === 'string' ? artifact.id : `artifact-${i}`}
                  artifact={linkResult(artifact, artifacts)}
                  context={{
                    conversationId: message.conversation_id,
                    messageId: message.id,
                    artifactId: typeof artifact?.id === 'string' ? artifact.id : undefined,
                  }}
                />
              ))}
            </div>
          ) : null}
          <time className="message__time message__time--assistant mono" dateTime={message.created_at || undefined}>
            {time}
          </time>
        </div>
      </div>
    </>
  );
}
