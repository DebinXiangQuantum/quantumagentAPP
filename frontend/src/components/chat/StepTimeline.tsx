/**
 * StepTimeline.tsx —— 助手消息的「思考 / 工具调用」按序步骤列表（v1.18）。
 *
 * 职责：把一次 Agent 运行按发生顺序逐条展示——思考 → 调用工具 → 思考 →
 * 调用工具 …… 每条各自可折叠（思考看全文；工具看参数与结果）。
 * Props 契约：
 *  - steps: MessageStep[]（畸形按空数组/空串降级，不崩溃）
 *  - active?: boolean（流式进行中：最后一步为思考时摘要显示「思考中…」）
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

function ReasoningStep(props: { content: string; active: boolean; agentLabel?: string }): JSX.Element {
  const t = useTranslate();
  const [expanded, setExpanded] = useState(false);
  const content = typeof props.content === 'string' ? props.content : '';
  const active = props.active === true;
  const chars = Array.from(content).length;
  const summary = active ? t('reasoning.thinking') : t('reasoning.chars', { n: chars });
  return (
    <div className="reasoning step-step" data-testid="step-reasoning" data-active={String(active)}>
      <button
        type="button"
        className="reasoning__header"
        aria-expanded={expanded}
        aria-label={t('reasoning.toggle')}
        onClick={() => setExpanded((v) => !v)}
      >
        <span className="reasoning__icon" aria-hidden="true">🧠</span>
        <span className="reasoning__title">{t('steps.thinkingTitle')}</span>
        {props.agentLabel ? <span className="step-agent">{props.agentLabel}</span> : null}
        <span className="reasoning__summary mono">{summary}</span>
        <span
          className={`reasoning__chevron${expanded ? ' reasoning__chevron--open' : ''}`}
          aria-hidden="true"
        >
          ▸
        </span>
      </button>
      {expanded ? (
        <div className="reasoning__body fade-in">
          <pre className="reasoning__text mono">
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
      className="tool-step step-step"
      data-testid="step-tool"
      data-tool={name}
      data-running={String(running)}
    >
      <button
        type="button"
        className="tool-step__header"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        data-testid="step-tool-toggle"
      >
        <span className="tool-step__icon" aria-hidden="true">🔧</span>
        <span className="tool-step__title">
          {t('steps.toolTitle')} <b className="mono">{name}</b>
        </span>
        {props.agentLabel ? <span className="step-agent">{props.agentLabel}</span> : null}
        <span className="tool-step__status mono" data-testid="step-tool-status">
          {running ? t('steps.running') : t('steps.done')}
        </span>
        <span
          className={`reasoning__chevron${expanded ? ' reasoning__chevron--open' : ''}`}
          aria-hidden="true"
        >
          ▸
        </span>
      </button>
      {expanded ? (
        <div className="tool-step__body fade-in" data-testid="step-tool-body">
          {args ? (
            <div className="tool-step__section">
              <div className="tool-step__label">{t('steps.arguments')}</div>
              <pre className="tool-step__code mono">{args}</pre>
            </div>
          ) : null}
          {result ? (
            <div className="tool-step__section">
              <div className="tool-step__label">{t('steps.result')}</div>
              <pre className="tool-step__code mono">{result}</pre>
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
  const steps = Array.isArray(props.steps) ? props.steps : [];
  if (steps.length === 0) return null;
  const active = props.active === true;
  return (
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
  );
}
