/**
 * Protein3DViewer.tsx —— 蛋白质（PDB）3D 渲染（3Dmol.js）。
 *
 * 与 Molecule3DViewer 的区别：大分子（几千个原子）不能走 V2000 Molfile
 * （999 原子上限），直接把 PDB 文本交给 3Dmol：主链 cartoon（按链配色）+
 * 非标准残基/配体 stick。数据来自后端 show_molecule_structure（RCSB PDB）。
 */
import { useEffect, useRef, useState } from 'react';
import type { GLViewer } from '3dmol';
import { useUiStore } from '../../../../store/uiStore';
import { readToken } from '../../styles/tokens';
import { t } from '../../i18n';
import { StateBox } from '../common/StateBox';

type ThreeDmol = typeof import('3dmol');
let libPromise: Promise<ThreeDmol> | null = null;
const load3Dmol = () => (libPromise ??= import('3dmol'));

interface Props {
  pdbText: string;
  label: string;
}

export function Protein3DViewer({ pdbText, label }: Props): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<GLViewer | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const theme = useUiStore((s) => s.theme);

  useEffect(() => {
    let disposed = false;
    const host = hostRef.current;
    load3Dmol()
      .then((lib) => {
        if (disposed || !host) return;
        viewerRef.current = lib.createViewer(host, {
          backgroundColor: readToken('bg-inset'),
          antialias: true,
        });
        setReady(true);
      })
      .catch((e: unknown) =>
        setError(t('viewer.loadFailed', { message: e instanceof Error ? e.message : String(e) })),
      );
    return () => {
      disposed = true;
      viewerRef.current?.clear();
      viewerRef.current = null;
      if (host) host.innerHTML = '';
    };
  }, []);

  // 隐藏的标签页重新显示、窗口缩放时同步画布尺寸
  useEffect(() => {
    const host = hostRef.current;
    if (!host || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const v = viewerRef.current;
      if (v && host.clientWidth > 0 && host.clientHeight > 0) {
        v.resize();
        v.render();
      }
    });
    ro.observe(host);
    return () => ro.disconnect();
  }, []);

  // PDB 文本变化：主链 cartoon（按链 spectrum 着色）+ 配体 stick
  useEffect(() => {
    const v = viewerRef.current;
    if (!v || !pdbText.trim()) return;
    v.removeAllModels();
    v.addModel(pdbText, 'pdb');
    v.setStyle({}, { cartoon: { color: 'spectrum' } });
    v.addStyle({ hetflag: true }, { stick: { radius: 0.2, colorscheme: 'Jmol' } });
    v.zoomTo();
    v.render();
  }, [pdbText, ready]);

  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    v.setBackgroundColor(readToken('bg-inset'), 1);
    v.render();
  }, [theme, ready]);

  return (
    <>
      <div ref={hostRef} className="viewer3d" role="img" aria-label={label} />
      {!ready && !error && <StateBox kind="loading" message={t('viewer.rendering')} />}
      {error && <StateBox kind="error" message={error} />}
    </>
  );
}
