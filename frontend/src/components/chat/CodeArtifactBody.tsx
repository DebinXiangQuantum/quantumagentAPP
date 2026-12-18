/**
 * CodeArtifactBody.tsx —— 对话内嵌「代码卡片」正文（artifact.type='code'）。
 *
 * 职责：展示本次分子计算实际执行 / 可复现的代码（QCL 源码或 PySCF 复现脚本），
 * 支持复制；QCL 源码可一键在分子画板打开并查看对应历史结果。
 * 契约：payload = { label, language, code, caption, run_id }
 */
import { useState, type JSX } from 'react';
import type { StudioRun } from '../../api/client';
import { useTranslate } from '../../i18n';
import { useAppStore as useStudioStore } from '../molecule-studio/store/appStore';

interface CodePayload {
  label?: unknown;
  language?: unknown;
  code?: unknown;
  caption?: unknown;
  run_id?: unknown;
  history?: StudioRun;
}

export function CodeArtifactBody({ payload }: { payload: unknown }): JSX.Element {
  const t = useTranslate();
  const p = (payload && typeof payload === 'object' ? payload : {}) as CodePayload;
  const code = typeof p.code === 'string' ? p.code : '';
  const language = typeof p.language === 'string' && p.language ? p.language : 'text';
  const label = typeof p.label === 'string' ? p.label : '';
  const caption = typeof p.caption === 'string' ? p.caption : '';
  const [copied, setCopied] = useState(false);

  const copy = (): void => {
    const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clip || typeof clip.writeText !== 'function') return;
    clip
      .writeText(code)
      .then(() => setCopied(true))
      .catch(() => undefined);
  };

  const openInStudio = (): void => {
    useStudioStore.getState().injectFromAgent({ format: 'qcl', content: code, label, history: p.history });
    if (typeof window !== 'undefined') window.location.hash = '#/molecule-studio';
  };

  return (
    <div className="code-card" data-testid="code-card">
      <div className="code-card__head">
        <span className="code-card__lang mono" data-testid="code-card-lang">
          {language}
        </span>
        {caption ? <span className="code-card__caption text-faint">{caption}</span> : null}
      </div>
      <pre className="code-card__code mono" data-testid="code-card-code">
        {code}
      </pre>
      <div className="code-card__actions">
        <button
          type="button"
          className="btn btn--sm molecule-card__btn"
          data-testid="code-card-copy"
          onClick={copy}
        >
          {copied ? t('code.card.copied') : t('code.card.copy')}
        </button>
        {language === 'qcl' ? (
          <button
            type="button"
            className="btn btn--sm molecule-card__btn"
            data-testid="code-card-open"
            onClick={openInStudio}
          >
            {t('code.card.openQcl')}
          </button>
        ) : null}
      </div>
    </div>
  );
}
