import { useEffect, useRef, useState } from 'react';
import type { GLViewer } from '3dmol';
import { bondsForDisplay3D } from '../../chem/build';
import { orientForDisplay } from '../../chem/geometry';
import type { MoleculeData } from '../../chem/model';
import { writeMolfile } from '../../chem/parsers';
import { t } from '../../i18n';
import { useUiStore } from '../../../../store/uiStore';
import { readToken } from '../../styles/tokens';
import { StateBox } from '../common/StateBox';

export type ViewStyle = 'ballstick' | 'stick' | 'spacefill';

type ThreeDmol = typeof import('3dmol');
let libPromise: Promise<ThreeDmol> | null = null;
const load3Dmol = () => (libPromise ??= import('3dmol'));

function styleSpec(style: ViewStyle) {
  switch (style) {
    case 'stick':
      return { stick: { radius: 0.2, colorscheme: 'Jmol' } };
    case 'spacefill':
      return { sphere: { colorscheme: 'Jmol' } };
    default:
      return { stick: { radius: 0.14, colorscheme: 'Jmol' }, sphere: { scale: 0.25, colorscheme: 'Jmol' } };
  }
}

interface Props {
  molecule: MoleculeData | null;
  style: ViewStyle;
  showLabels: boolean;
  /** 数值变化时重置视角 */
  resetSignal: number;
  label: string;
}

/** 3D 预览：基于 3Dmol.js。分子数据以 Molfile 交给 3Dmol，坐标保持 Å 不变。 */
export function Molecule3DViewer({ molecule, style, showLabels, resetSignal, label }: Props) {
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
      .catch((e: unknown) => setError(t('viewer.loadFailed', { message: e instanceof Error ? e.message : String(e) })));
    return () => {
      disposed = true;
      viewerRef.current?.clear();
      viewerRef.current = null;
      if (host) host.innerHTML = '';
    };
  }, []);

  // 隐藏的标签页重新显示、窗口缩放时，同步画布尺寸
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

  // 分子变化：重新载入；换了分子时自动缩放到合适视角，同一分子只是坐标变化（如拖动参数滑块）时保持视角
  const signatureRef = useRef('');
  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    v.removeAllModels();
    const signature = molecule ? molecule.atoms.map((a) => a.element).join(',') : '';
    if (molecule && molecule.atoms.length > 0) {
      // 显示时转到主轴方向（只旋转，不改分子数据）
      const shown = { ...molecule, coords: orientForDisplay(molecule.coords), bonds: bondsForDisplay3D(molecule) };
      v.addModel(writeMolfile(shown), 'sdf', { keepH: true });
      v.setStyle({}, styleSpec(style));
      if (signature !== signatureRef.current) v.zoomTo();
    }
    signatureRef.current = signature;
    v.render();
    // 样式与标签由下面两个 effect 维护；这里只在分子变化时执行，避免切换样式时重置视角
  }, [molecule, ready]);

  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    v.setStyle({}, styleSpec(style));
    v.render();
  }, [style, ready]);

  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    v.setBackgroundColor(readToken('bg-inset'), 1);
    v.removeAllLabels();
    if (showLabels && molecule) {
      v.addPropertyLabels('elem', {}, {
        fontColor: readToken('text-primary'),
        fontSize: 12,
        showBackground: false,
        alignment: 'center',
        inFront: true,
      } as Parameters<GLViewer['addPropertyLabels']>[2]);
    }
    v.render();
  }, [showLabels, molecule, theme, ready]);

  useEffect(() => {
    const v = viewerRef.current;
    if (!v || resetSignal === 0) return;
    v.zoomTo();
    v.render();
  }, [resetSignal]);

  return (
    <>
      <div ref={hostRef} className="viewer3d" role="img" aria-label={label} />
      {!ready && !error && <StateBox kind="loading" message={t('viewer.rendering')} />}
      {error && <StateBox kind="error" message={error} />}
    </>
  );
}
