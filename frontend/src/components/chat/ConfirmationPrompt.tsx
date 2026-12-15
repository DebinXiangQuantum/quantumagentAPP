/**
 * ConfirmationPrompt.tsx —— v1.20 人在回路确认闸门（对话内嵌确认卡片）。
 *
 * 触发：Agent 调 request_confirmation 工具 → 会话 SSE confirmation.requested
 * → appStore.pendingConfirmationByCid[cid]。展示 question（必填）+ 可选
 * summary（Markdown 要点：分子/方法/基组/节点…），两个按钮：
 *  - 「确认」→ POST confirmations {decision:'confirm'} → 后端继续计算；
 *  - 「取消」→ POST confirmations {decision:'cancel'} → 后端停止后续计算。
 * 提交中按钮禁用；失败内联展示错误（可重试）。
 * Props 契约：无 props（数据来自 appStore）。无待确认请求时返回 null。
 */
import { useTranslate } from '../../i18n';
import { useAppStore } from '../../store/appStore';
import { MarkdownContent } from './MarkdownContent';

export function ConfirmationPrompt(): JSX.Element | null {
  const t = useTranslate();
  const activeCid = useAppStore((s) => s.activeConversationId);
  const pending = useAppStore((s) =>
    activeCid ? s.pendingConfirmationByCid[activeCid] : undefined,
  );
  const submitting = useAppStore((s) => s.confirmationSubmitting);
  const error = useAppStore((s) => s.confirmationError);
  const respond = useAppStore((s) => s.respondConfirmation);

  if (!activeCid || !pending) return null;

  return (
    <div
      className="confirmation-prompt card"
      data-testid="confirmation-prompt"
      role="group"
      aria-label={t('confirmation.title')}
    >
      <p className="confirmation-prompt__title">{t('confirmation.title')}</p>
      <p className="confirmation-prompt__question" data-testid="confirmation-question">
        {pending.question}
      </p>
      {pending.summary ? (
        <div className="confirmation-prompt__summary">
          <MarkdownContent content={pending.summary} />
        </div>
      ) : null}
      {error ? (
        <p className="confirmation-prompt__error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="confirmation-prompt__actions">
        <button
          type="button"
          className="btn btn--primary btn--sm"
          data-testid="confirmation-confirm"
          disabled={submitting}
          onClick={() => void respond(activeCid, 'confirm')}
        >
          {submitting ? t('confirmation.submitting') : t('confirmation.confirm')}
        </button>
        <button
          type="button"
          className="btn btn--sm"
          data-testid="confirmation-cancel"
          disabled={submitting}
          onClick={() => void respond(activeCid, 'cancel')}
        >
          {t('confirmation.cancel')}
        </button>
      </div>
    </div>
  );
}
