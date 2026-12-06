import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Ketcher } from 'ketcher-core';
import { t } from '../../i18n';
import { useUiStore } from '../../../../store/uiStore';
import { StateBox } from '../common/StateBox';

const KetcherEditor = lazy(() => import('./KetcherEditor'));

class LoadBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };

  static getDerivedStateFromError(err: unknown) {
    return { error: err instanceof Error ? err.message : String(err) };
  }

  render() {
    if (this.state.error) {
      return (
        <StateBox
          kind="error"
          message={t('board.loadFailed', { message: this.state.error })}
          action={
            <button type="button" className="btn" onClick={() => window.location.reload()}>
              {t('common.retry')}
            </button>
          }
        />
      );
    }
    return this.props.children;
  }
}

function BoardSkeleton() {
  return (
    <>
      <div className="skeleton-board" aria-hidden="true">
        <div className="skeleton" />
        <div className="skeleton" />
        <div className="skeleton" />
      </div>
      <StateBox kind="loading" overlay message={t('board.loading')} />
    </>
  );
}

interface Props {
  onReady: (ketcher: Ketcher) => void;
  onError: (message: string) => void;
}

/** 在编辑器自己的 React 根内处理懒加载、初始化与加载失败。 */
function BoardContent({ onReady, onError }: Props): JSX.Element {
  const [ready, setReady] = useState(false);
  const handleInit = useCallback(
    (k: Ketcher) => {
      setReady(true);
      onReady(k);
    },
    [onReady],
  );
  return (
    <LoadBoundary>
      <Suspense fallback={null}>
        <KetcherEditor onInit={handleInit} onError={onError} />
      </Suspense>
      {!ready && <BoardSkeleton />}
    </LoadBoundary>
  );
}

/**
 * Ketcher 3.7 异步初始化时使用全局实例表，StrictMode 重复挂载会注销仍在初始化的实例。
 * 仅编辑器使用独立 React 根。延后到当前提交结束再创建或卸载，快速离开时取消挂载。
 */
export function KetcherBoard({ onReady, onError }: Props): JSX.Element {
  const host = useRef<HTMLDivElement>(null);
  const theme = useUiStore((s) => s.theme);
  useEffect(() => {
    const node = host.current;
    if (!node) return;
    let active = true;
    let root: Root | undefined;
    queueMicrotask(() => {
      if (!active) return;
      root = createRoot(node);
      root.render(<BoardContent
        onReady={(editor) => { if (active) onReady(editor); }}
        onError={(message) => { if (active) onError(message); }}
      />);
    });
    return () => {
      active = false;
      if (root) queueMicrotask(() => root?.unmount());
    };
  }, [onReady, onError]);
  return <div ref={host} className="ketcher-host" data-theme={theme} />;
}
