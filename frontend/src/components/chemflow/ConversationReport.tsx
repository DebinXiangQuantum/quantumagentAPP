/**
 * ConversationReport.tsx —— 从对话分子卡片进入的「计算报告」视图。
 *
 * 读取会话中已持久化的 artifacts（分子结构 / 结果曲线 / 代码 / 计算结果），
 * 把本次计算的完整结果集中展示，而不是跳去分子画板。
 */
import { useEffect, useMemo, useState, type JSX } from 'react';
import { getApi } from '../../api';
import { useTranslate } from '../../i18n';
import type { Artifact, Message } from '../../types/domain';
import { ArtifactCard } from '../chat/ArtifactCard';
import './ConversationReport.css';

export interface ReportFocus {
  conversationId: string;
  messageId?: string;
  artifactId?: string;
}

interface MessageArtifacts {
  message: Message;
  artifacts: Artifact[];
}

const REPORT_TYPES = new Set(['molecule', 'series', 'result', 'code']);

function readArtifacts(message: Message): Artifact[] {
  if (!Array.isArray(message.artifacts)) return [];
  return message.artifacts.filter(
    (a): a is Artifact => Boolean(a) && typeof a === 'object' && REPORT_TYPES.has(a.type),
  );
}

/** 关联代码：同一会话里与当前标题共享关键词的最近一条 code artifact。 */
function findRelatedCode(groups: MessageArtifacts[], primary: MessageArtifacts | null): Artifact | null {
  if (!primary) return null;
  const primaryText = [
    primary.message.content ?? '',
    ...primary.artifacts.map((a) => `${a.title ?? ''} ${JSON.stringify(a.payload ?? {}).slice(0, 300)}`),
  ].join(' ');
  const keywords = Array.from(primaryText.matchAll(/[A-Za-z0-9]{3,}/g))
    .map((m) => m[0].toLowerCase())
    .filter((w) => !/^(the|and|for|with|from|result|series|total|energy|molecule|card|code|rhf|sto|3g)$/.test(w));
  const freq = new Map<string, number>();
  for (const w of keywords) freq.set(w, (freq.get(w) ?? 0) + 1);
  const top = Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([w]) => w);
  let best: Artifact | null = null;
  let bestScore = 0;
  for (const g of groups) {
    for (const a of g.artifacts) {
      if (a.type !== 'code') continue;
      const payload = (a.payload && typeof a.payload === 'object' ? a.payload : {}) as Record<string, unknown>;
      const text = `${a.title ?? ''} ${typeof payload.code === 'string' ? payload.code : ''}`.toLowerCase();
      const score = top.reduce((n, w) => n + (text.includes(w) ? 1 : 0), 0);
      if (score > bestScore) {
        bestScore = score;
        best = a;
      }
    }
  }
  return bestScore > 0 ? best : null;
}

export function ConversationReport({
  focus,
  hasPipelineRuns = false,
  onBackToPipeline,
}: {
  focus: ReportFocus;
  hasPipelineRuns?: boolean;
  onBackToPipeline?: () => void;
}): JSX.Element {
  const t = useTranslate();
  const [title, setTitle] = useState('');
  const [groups, setGroups] = useState<MessageArtifacts[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getApi()
      .getConversation(focus.conversationId)
      .then((detail) => {
        if (cancelled) return;
        setTitle(detail.title ?? '');
        const list: MessageArtifacts[] = [];
        for (const message of detail.messages ?? []) {
          const artifacts = readArtifacts(message);
          if (artifacts.length > 0) list.push({ message, artifacts });
        }
        setGroups(list);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [focus.conversationId]);

  const primary = useMemo(() => {
    if (focus.artifactId) {
      const hit = groups.find((g) => g.artifacts.some((a) => a.id === focus.artifactId));
      if (hit) return hit;
    }
    if (focus.messageId) {
      const hit = groups.find((g) => g.message.id === focus.messageId);
      if (hit) return hit;
    }
    return groups.length ? groups[groups.length - 1] : null;
  }, [groups, focus.messageId, focus.artifactId]);

  const relatedCode = useMemo(() => findRelatedCode(groups, primary), [groups, primary]);
  const otherGroups = groups.filter((g) => g !== primary && g !== null);

  const renderCard = (artifact: Artifact, messageId: string): JSX.Element => (
    <ArtifactCard
      key={artifact.id || `${artifact.type}-${artifact.title}`}
      artifact={artifact}
      context={{
        conversationId: focus.conversationId,
        messageId,
        artifactId: artifact.id,
        hideReportButton: true,
      }}
    />
  );

  return (
    <section className="conversation-report" data-testid="conversation-report">
      <header className="conversation-report__header">
        <div>
          <h2 className="conversation-report__title">{t('report.conversationTitle')}</h2>
          <p className="conversation-report__subtitle">{title || focus.conversationId}</p>
        </div>
        {hasPipelineRuns && onBackToPipeline ? (
          <button type="button" className="btn btn--sm" onClick={onBackToPipeline}>
            {t('report.backToPipeline')}
          </button>
        ) : null}
      </header>

      {error ? (
        <div className="trajectory-page__error" role="alert">{error}</div>
      ) : null}
      {loading ? (
        <div className="conversation-report__empty">{t('report.loading')}</div>
      ) : groups.length === 0 ? (
        hasPipelineRuns ? (
          <div className="conversation-report__empty">
            {t('report.empty')}
            <p className="text-faint">{t('report.openFromChat')}</p>
          </div>
        ) : null
      ) : (
        <div className="conversation-report__body">
          {primary ? (
            <div className="conversation-report__section" data-testid="report-primary">
              <h3 className="conversation-report__section-title">{t('report.currentResult')}</h3>
              <div className="message__artifacts conversation-report__cards">
                {primary.artifacts.map((a) => renderCard(a, primary.message.id))}
              </div>
            </div>
          ) : null}
          {relatedCode && !primary?.artifacts.some((a) => a.id === relatedCode.id) ? (
            <div className="conversation-report__section">
              <h3 className="conversation-report__section-title">{t('artifact.type.code')}</h3>
              <div className="message__artifacts conversation-report__cards">
                {renderCard(relatedCode, groups.find((g) => g.artifacts.some((a) => a.id === relatedCode.id))?.message.id ?? '')}
              </div>
            </div>
          ) : null}
          {otherGroups.length > 0 ? (
            <details className="conversation-report__others">
              <summary>{t('report.otherResults')} ({otherGroups.length})</summary>
              <div className="conversation-report__other-list">
                {otherGroups.map((g) => (
                  <div key={g.message.id} className="conversation-report__section">
                    <h4 className="conversation-report__section-title">
                      {g.artifacts.map((a) => a.title).filter(Boolean).join(' · ') || t('report.noArtifact')}
                    </h4>
                    <div className="message__artifacts conversation-report__cards">
                      {g.artifacts.map((a) => renderCard(a, g.message.id))}
                    </div>
                  </div>
                ))}
              </div>
            </details>
          ) : null}
        </div>
      )}
    </section>
  );
}
