/**
 * ConversationReportPage.tsx —— 独立的「对话计算报告」页（与「分子轨迹」分开）。
 * 只展示当前会话 / 深链定位的计算结果卡片，不混入 ChemFlow 流水线列表。
 */
import type { JSX } from 'react';
import { useTranslate } from '../../i18n';
import { useUiStore } from '../../store/uiStore';
import { useAppStore } from '../../store/appStore';
import { ConversationReport } from './ConversationReport';

export function ConversationReportPage(): JSX.Element {
  const t = useTranslate();
  const focusReport = useUiStore((s) => s.focusReport);
  const activeCid = useAppStore((s) => s.activeConversationId);
  const focus = focusReport?.conversationId ? focusReport : (activeCid ? { conversationId: activeCid } : null);
  return (
    <section className="trajectory-page" data-testid="reports-page" aria-label={t('nav.reports')}>
      <div className="trajectory-page__inner">
        {focus ? <ConversationReport focus={focus} hasPipelineRuns={false} /> : null}
      </div>
    </section>
  );
}
