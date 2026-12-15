/**
 * StepTimeline.tsx —— 助手消息的「思考 / 工具调用」连贯时间线（v1.21）。
 *
 * 职责：把一次 Agent 运行按发生顺序逐条展示——思考 → 命令执行 → 思考 →
 * 命令执行 …… 左侧一条竖线把各步骤节点连成一线（Codex 风格），每步一行
 * （节点图标 + 标题 + 摘要 + chevron），展开后看思考全文 / 工具参数与结果。
 * Props 契约：
 *  - steps: MessageStep[]（畸形按空数组/空串降级，不崩溃）
 *  - active?: boolean（流式进行中：最后一步为思考时摘要显示「思考中…」）
 *  - agentNameOf?: (agentId) => 显示名（子专家步骤的归属标签）
 */
import { useState } from 'react';
import { useTranslate } from '../../i18n';
import type { MessageStep } from '../../types/domain';
import { StreamingCursor } from './StreamingCursor';

/** 工具参数可能是 JSON 字符串：尽量缩进美化，解析失败原样展示。 */
function prettyArguments(raw: string): string {
  const text = typeof raw === 'string' ? raw : '';
  if (!text.trim()) return '';
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** 时间线节点（左侧圆形徽标，落在竖线上）：思考=✦，命令=⌘。 */
function StepNode(props: { kind: 'reasoning' | 'tool' }): JSX.Element {
  return (
    <span className={`step-node step-node--${props.kind}`} aria-hidden="true">
      {props.kind === 'tool' ? '⌘' : '✦'}
    </span>
  );
}

function ReasoningStep(props: {
  content: string;
  active: boolean;
  agentLabel?: string;
}): JSX.Element {
  const t = useTranslate();
  const [expanded, setExpanded] = useState(false);
  const content = typeof props.content === 'string' ? props.content : '';
  const active = props.active === true;
  const chars = Array.from(content).length;
  // 流式进行中的最后一步摘要显示「思考中…」，完成后显示字数
  const summary = active ? t('reasoning.thinking') : t('reasoning.chars', { n: chars });
  return (
    <div className="step-item__inner" data-testid="step-reasoning" data-active={String(active)}>
      <StepNode kind="reasoning" />
      <button
        type="button"
        className="step-row"
        aria-expanded={expanded}
        aria-label={t('reasoning.toggle')}
        onClick={() => setExpanded((v) => !v)}
      >
        <span className="step-row__title">{t('steps.thinkingTitle')}</span>
        {props.agentLabel ? <span className="step-agent">{props.agentLabel}</span> : null}
        <span className="step-row__meta mono">{summary}</span>
        <span
          className={`step-row__chevron${expanded ? ' step-row__chevron--open' : ''}`}
          aria-hidden="true"
        >
          ▸
        </span>
      </button>
      {expanded ? (
        <div className="step-body step-body--reasoning fade-in">
          <pre className="step-body__text mono">
            {content}
            {active ? <StreamingCursor /> : null}
          </pre>
        </div>
      ) : null}
    </div>
  );
}

function ToolStepView(props: { step: MessageStep; agentLabel?: string }): JSX.Element {
  const t = useTranslate();
  const [expanded, setExpanded] = useState(false);
  const step = props.step ?? ({} as MessageStep);
  const name = typeof step.tool === 'string' && step.tool.length > 0 ? step.tool : 'unknown';
  const args = prettyArguments(typeof step.arguments === 'string' ? step.arguments : '');
  const result = typeof step.result === 'string' ? step.result : '';
  const running = step.status === 'running';
  return (
    <div
      className="step-item__inner"
      data-testid="step-tool"
      data-tool={name}
      data-running={String(running)}
    >
      <StepNode kind="tool" />
      <button
        type="button"
        className="step-row"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        data-testid="step-tool-toggle"
      >
        <span className="step-row__title">
          {running ? t('steps.toolRunning') : t('steps.toolRan')}
        </span>
        <span className="step-row__detail mono">{name}</span>
        {props.agentLabel ? <span className="step-agent">{props.agentLabel}</span> : null}
        <span className="step-row__meta mono" data-testid="step-tool-status">
          {running ? t('steps.running') : t('steps.done')}
        </span>
        <span
          className={`step-row__chevron${expanded ? ' step-row__chevron--open' : ''}`}
          aria-hidden="true"
        >
          ▸
        </span>
      </button>
      {expanded ? (
        <div className="step-body step-body--tool fade-in" data-testid="step-tool-body">
          {args ? (
            <div className="step-body__section">
              <div className="step-body__label">{t('steps.arguments')}</div>
              <pre className="step-body__code mono">{args}</pre>
            </div>
          ) : null}
          {result ? (
            <div className="step-body__section">
              <div className="step-body__label">{t('steps.result')}</div>
              <pre className="step-body__code mono">{result}</pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function StepTimeline(props: {
  steps: MessageStep[];
  active?: boolean;
  agentNameOf?: (agentId: string) => string;
}): JSX.Element | null {
  const t = useTranslate();
  const steps = Array.isArray(props.steps) ? props.steps : [];
  if (steps.length === 0) return null;
  const active = props.active === true;
  // 汇总头：只统计工具步骤（思考步骤不计入「已执行命令」）
  const toolCount = steps.filter((s) => s?.kind === 'tool').length;
  return (
    <div className="step-timeline-wrap">
      {toolCount > 0 ? (
        <div className="step-timeline__summary" data-testid="step-timeline-summary">
          {t('steps.summary', { n: toolCount })}
        </div>
      ) : null}
      <ol className="step-timeline" data-testid="step-timeline">
        {steps.map((step, i) => {
          const kind = step?.kind === 'tool' ? 'tool' : 'reasoning';
          const last = i === steps.length - 1;
          const agentId = typeof step?.agent === 'string' ? step.agent : '';
          const agentLabel = agentId
            ? props.agentNameOf
              ? props.agentNameOf(agentId)
              : agentId
            : '';
          return (
            <li
              key={`step-${i}`}
              className="step-timeline__item"
              data-testid="step-item"
              data-kind={kind}
            >
              {kind === 'tool' ? (
                <ToolStepView step={step} agentLabel={agentLabel} />
              ) : (
                <ReasoningStep
                  content={typeof step?.content === 'string' ? step.content : ''}
                  active={active && last}
                  agentLabel={agentLabel}
                />
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
