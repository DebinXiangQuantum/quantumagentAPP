/**
 * ThinkingIndicator.tsx —— 模型思考空窗期的动态状态指示器。
 *
 * 职责：在 SSE 首帧尚未到达、正文为空时，用三点循环动画明确表达“仍在处理”，
 * 避免静态文案让用户误以为任务停止。
 * Props 契约：{ label: string }——畸形/空标签回退为“思考中…”。
 * 失败行为：纯展示组件，不抛异常；reduced-motion 由全局媒体查询降级。
 */
import { useTranslate } from '../../i18n';

export function ThinkingIndicator(props: { label?: string }): JSX.Element {
  const t = useTranslate();
  const label = typeof props.label === 'string' && props.label.trim() ? props.label : t('reasoning.thinking');
  return (
    <span className="thinking-indicator message__thinking" role="status" aria-live="polite" data-testid="thinking-indicator">
      <span className="thinking-indicator__dots" aria-hidden="true">
        <span className="thinking-indicator__dot" />
        <span className="thinking-indicator__dot" />
        <span className="thinking-indicator__dot" />
      </span>
      <span>{label}</span>
    </span>
  );
}
