/**
 * renderers.tsx —— Artifact 正文渲染器分发（ARCHITECTURE §6）。
 *
 * 职责：按 type 分发到专用可视化组件；未知 type / 载荷不匹配 → 原始 JSON 视图。
 * 契约：任何分支都不抛异常（渲染器内部自行降级），保证卡片永不白屏。
 */
import type { JSX } from 'react';
import { useTranslate } from '../../i18n';
import { CircuitCanvas } from '../viz/CircuitCanvas';
import { CountsHistogram } from '../viz/CountsHistogram';
import { WaveformCanvas } from '../viz/WaveformCanvas';
import { MoleculeArtifactBody } from './MoleculeArtifactBody';
import { ResultArtifactBody } from './ResultArtifactBody';
import { CodeArtifactBody } from './CodeArtifactBody';
import { SeriesArtifactBody } from './SeriesArtifactBody';

/** Artifact 所在上下文（用于从卡片跳转计算报告时定位会话与产物）。 */
export interface ArtifactContext {
  conversationId?: string;
  messageId?: string;
  artifactId?: string;
  compact?: boolean;
  hideReportButton?: boolean;
}

/** 原始 JSON 降级视图（含"原始数据"标记，供测试与用户识别）。 */
export function JsonFallbackBody(props: { payload: unknown }): JSX.Element {
  const t = useTranslate();
  let text: string;
  try {
    text = JSON.stringify(props.payload, null, 2) ?? String(props.payload);
  } catch {
    text = String(props.payload);
  }
  return (
    <div className="json-fallback">
      <p className="json-fallback__hint text-faint">{t('artifact.rawData')}</p>
      <pre className="artifact-json mono">{text}</pre>
    </div>
  );
}

export function renderArtifactBody(
  type: string,
  payload: unknown,
  context?: ArtifactContext,
): JSX.Element {
  switch (type) {
    case 'circuit':
      return <CircuitCanvas payload={payload} />;
    case 'counts':
      return <CountsHistogram payload={payload} />;
    case 'waveform':
      return <WaveformCanvas payload={payload} />;
    case 'molecule':
      return <MoleculeArtifactBody payload={payload} context={context} hideReportButton={context?.hideReportButton} />;
    case 'series':
      return <SeriesArtifactBody payload={payload} />;
    case 'result':
      return <ResultArtifactBody payload={payload} />;
    case 'code':
      return <CodeArtifactBody payload={payload} />;
    default:
      return <JsonFallbackBody payload={payload} />;
  }
}
