/**
 * ConversationReport.tsx —— 从对话分子卡片进入的「计算报告」视图。
 *
 * 与「分子轨迹」页共用同一套版式：左侧结果列表 + 右侧详情（概要 / 标签页 /
 * 带左侧强调线的区块 + 能量结果表），读取会话中已持久化的 artifacts。
 */
import { useEffect, useMemo, useState, type JSX } from 'react';
import { getApi } from '../../api';
import { useTranslate } from '../../i18n';
import type { Artifact, Message } from '../../types/domain';
import { ArtifactCard } from '../chat/ArtifactCard';
import { seriesModeOf } from '../chat/SeriesArtifactBody';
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

type ReportTab = 'all' | 'series' | 'molecule' | 'code';

export interface ReportGroup {
  conversationId: string;
  messageId: string;
  title: string;
  artifacts: Artifact[];
  relatedCode?: Artifact | null;
}

/** 合并同一计算的多次尝试（如名称大小写/下标/「比较 vs 对比」差异）。 */
function reportKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[₂２]/g, '2')
    .replace(/[（(].*?[）)]/g, '')
    .replace(/(计算结果|结果曲线|修复版|比较|对比|氯化氢|氢气分子|e=-?[\d.]+|rhf\/sto-3g|sto-3g)/g, '')
    .replace(/[^a-z0-9\u4e00-\u9fa5]/g, '')
    .trim();
}

function reportScore(group: ReportGroup): number {
  const hasMetrics = group.artifacts.some((a) => {
    if (a.type === 'series') return seriesModeOf(a.payload) === 'metrics';
    if (a.type === 'result') {
      const payload = a.payload && typeof a.payload === 'object' ? a.payload as Record<string, unknown> : {};
      return Array.isArray(payload.metrics) && payload.metrics.length > 0;
    }
    return false;
  });
  return (hasMetrics ? 100 : 0) + group.artifacts.length;
}

/** 去重：同一次计算只保留信息最完整的一条（并列时取最新）。 */
export function dedupeReportGroups(groups: ReportGroup[]): ReportGroup[] {
  const byKey = new Map<string, ReportGroup>();
  for (const g of groups) {
    const key = reportKey(g.title) || `${g.conversationId}:${g.messageId}`;
    const prev = byKey.get(key);
    if (!prev || reportScore(g) >= reportScore(prev)) byKey.set(key, g);
  }
  return Array.from(byKey.values());
}

/** 报告详情区（与分子轨迹详情共用同一套区块/标签样式）。 */
export function ReportDetail({ group }: { group: ReportGroup }): JSX.Element {
  const t = useTranslate();
  const [tab, setTab] = useState<ReportTab>('all');
  const artifacts = useMemo(() => {
    const list = [...group.artifacts];
    if (group.relatedCode && !list.some((a) => a.id === group.relatedCode?.id)) {
      list.push(group.relatedCode);
    }
    return list;
  }, [group.artifacts, group.relatedCode]);
  const allTabs: Array<{ id: ReportTab; label: string }> = [
    { id: 'all', label: t('report.tabAll') },
    { id: 'series', label: t('report.tabMetrics') },
    { id: 'molecule', label: t('report.tabMolecule') },
    { id: 'code', label: t('report.tabCode') },
  ];
  const tabs = allTabs.filter((item) => item.id === 'all' || artifacts.some((a) => a.type === item.id || (item.id === 'series' && a.type === 'result')));
  const visible = tab === 'all' ? artifacts : artifacts.filter((a) => a.type === tab || (tab === 'series' && a.type === 'result'));
  const renderCard = (artifact: Artifact): JSX.Element => (
    <ArtifactCard
      key={artifact.id || `${artifact.type}-${artifact.title}`}
      artifact={artifact}
      context={{
        conversationId: group.conversationId,
        messageId: group.messageId,
        artifactId: artifact.id,
        hideReportButton: true,
      }}
    />
  );
  const blockTitle = (artifact: Artifact): string =>
    artifact.type === 'series' || artifact.type === 'result'
      ? t('report.tabMetrics')
      : artifact.type === 'molecule'
        ? t('report.tabMolecule')
        : t('report.tabCode');

  return (
    <>
      <div className="trajectory-detail__summary">
        <div className="trajectory-detail__facts">
          <span className="trajectory-detail__formula">{group.title}</span>
          <span className="decision-badge is-accept">{t('artifact.type.result')}</span>
          <span className="mono">{t('report.currentResult')}</span>
        </div>
      </div>
      <div className="detail-tabs" role="tablist" data-testid="report-tabs">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`detail-tab${tab === item.id ? ' is-active' : ''}`}
            data-testid={`report-tab-${item.id}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="detail-tab__panel">
        {visible.map((a) => {
          const isMetricsBlock = a.type === 'series' && seriesModeOf(a.payload) === 'metrics';
          return isMetricsBlock ? (
            renderCard(a)
          ) : (
            <div className="trajectory-detail__block" key={a.id || `${a.type}-${a.title}`}>
              <h3 className="trajectory-detail__block-title">{blockTitle(a)}</h3>
              {renderCard(a)}
            </div>
          );
        })}
      </div>
    </>
  );
}

function shortTitle(group: MessageArtifacts): string {
  const named = group.artifacts.find((a) => a.title && a.title.trim())?.title
    ?? group.artifacts.find((a) => a.type === 'series')?.title
    ?? '';
  return named.replace(/(计算结果|结果曲线)$/, '').trim() || '计算结果';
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
  const [selectedId, setSelectedId] = useState<string | null>(null);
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
        const initial = (focus.artifactId
          ? list.find((g) => g.artifacts.some((a) => a.id === focus.artifactId))
          : null)
          ?? (focus.messageId ? list.find((g) => g.message.id === focus.messageId) : null)
          ?? list[list.length - 1]
          ?? null;
        setSelectedId(initial?.message.id ?? null);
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
  }, [focus.conversationId, focus.messageId, focus.artifactId]);

  const primary = useMemo(
    () => groups.find((g) => g.message.id === selectedId) ?? groups[groups.length - 1] ?? null,
    [groups, selectedId],
  );
  const relatedCode = useMemo(() => findRelatedCode(groups, primary), [groups, primary]);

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

      {error ? <div className="trajectory-page__error" role="alert">{error}</div> : null}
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
        <div className="trajectory-page__body conversation-report__body">
          <aside className="trajectory-nav">
            <div className="trajectory-nav__group">
              <span className="trajectory-nav__label">{t('report.resultList')}</span>
              <ul className="trajectory-nav__list" data-testid="report-list">
                {groups.map((g) => (
                  <li key={g.message.id} className="trajectory-nav__mol">
                    <button
                      type="button"
                      className={`trajectory-nav__btn${g === primary ? ' is-active' : ''}`}
                      onClick={() => setSelectedId(g.message.id)}
                    >
                      <span className="trajectory-nav__formula truncate">{shortTitle(g)}</span>
                      <span className="decision-badge is-accept">{t('artifact.type.result')}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </aside>

          <div className="trajectory-detail" data-testid="report-primary">
            {primary ? (
              <ReportDetail
                group={{
                  conversationId: focus.conversationId,
                  messageId: primary.message.id,
                  title: shortTitle(primary),
                  artifacts: primary.artifacts,
                  relatedCode,
                }}
              />
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
