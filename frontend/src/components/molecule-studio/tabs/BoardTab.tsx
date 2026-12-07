import { useCallback, useEffect, useRef, useState } from 'react';
// 只引入类型：ketcher-core 体积很大，运行时代码随画板一起懒加载，不进首屏主包
import type { Ketcher, SupportedFormat } from 'ketcher-core';
import { scopeWarnings } from '../chem/build';
import { getChemService } from '../chem/chemService';
import { atomicNumber, defaultMultiplicity, type MoleculeData } from '../chem/model';
import { parseMolfileRecord } from '../chem/parsers';
import { KetcherBoard } from '../components/board/KetcherBoard';
import { Alert } from '../components/common/Alert';
import { ChargeSpinFields } from '../components/common/ChargeSpinFields';
import { ConfirmDialog } from '../components/common/ConfirmDialog';
import { ViewerPanel } from '../components/viewer/ViewerPanel';
import { t } from '../i18n';
import { useAppStore, type BoardHandoff } from '../store/appStore';
import { errorMessage, sentence } from '../utils/format';

/** 画板停止编辑多久后重新生成 3D（毫秒）。 */
const REGENERATE_DELAY_MS = 500;
const TOAST_MS = 3000;

/**
 * 读取画板结构。含芳香键时先用 Ketcher 自带的 Indigo 转成 Kekulé 结构：
 * 芳香键本身不带键级，直接交给构象生成会把芳环当成饱和环补氢；
 * Indigo 掌握画板上每个原子的隐式氢数（如吡咯的 NH），能正确转换。
 */
async function readBoardMolfile(k: Ketcher): Promise<string> {
  const molfile = await k.getMolfile('v2000');
  let aromatic = false;
  try {
    aromatic = parseMolfileRecord(molfile.split('\n')).bonds?.some((b) => b.order === 'aromatic') ?? false;
  } catch {
    // 无法预检时按原样交给后续步骤，由它报错
  }
  if (!aromatic) return molfile;
  const kekule = await k.indigo.dearomatize(k.editor.struct());
  // SupportedFormat.mol 的取值就是 'mol'
  return k.formatterFactory.create('mol' as unknown as SupportedFormat).getStructureFromStructAsync(kekule);
}

function nextFrames(n: number): Promise<void> {
  return new Promise((resolve) => {
    const step = (left: number) => {
      if (left <= 0) return resolve();
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => step(left - 1));
      else setTimeout(() => step(left - 1), 16);
    };
    step(n);
  });
}

function summarize(mol: MoleculeData) {
  let formalCharge = 0;
  let nuclearCharge = 0;
  let unpaired = 0;
  for (const a of mol.atoms) {
    formalCharge += a.charge;
    nuclearCharge += atomicNumber(a.element);
    unpaired += a.radical;
  }
  return { formalCharge, nuclearCharge, unpaired };
}

/** 标签 1：Ketcher 2D 画板 + 3D 预览。 */
export function BoardTab() {
  const ketcherRef = useRef<Ketcher | null>(null);
  const releaseEditor = useRef<(() => void) | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const requestRef = useRef(0);
  /** 从标签 2/3 送来的分子：画板结构未改动时沿用它的 3D 坐标 */
  const pinnedRef = useRef<{ idcode: string; molecule: MoleculeData } | null>(null);

  const [ready, setReady] = useState(false);
  const [molecule, setMolecule] = useState<MoleculeData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [boardNotice, setBoardNotice] = useState<string | null>(null);
  const [chargeOverride, setChargeOverride] = useState<number | null>(null);
  const [multOverride, setMultOverride] = useState<number | null>(null);
  const [pendingHandoff, setPendingHandoff] = useState<BoardHandoff | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const handoff = useAppStore((s) => s.handoff);
  const clearHandoff = useAppStore((s) => s.clearHandoff);
  const setCurrent = useAppStore((s) => s.setCurrent);

  const summary = molecule ? summarize(molecule) : null;
  const totalCharge = chargeOverride ?? summary?.formalCharge ?? 0;
  const electrons = summary ? summary.nuclearCharge - totalCharge : null;
  const multiplicity =
    multOverride ??
    (summary ? (summary.unpaired > 0 ? summary.unpaired + 1 : defaultMultiplicity(electrons!)) : 1);

  const regenerate = useCallback(async () => {
    const k = ketcherRef.current;
    if (!k) return;
    const req = ++requestRef.current;
    const service = getChemService();
    try {
      const molfile = await readBoardMolfile(k);
      const pinned = pinnedRef.current;
      if (pinned) {
        const idcode = await service.idcode(molfile);
        if (req !== requestRef.current) return;
        if (idcode === pinned.idcode) {
          setError(null);
          setMolecule(pinned.molecule);
          setBusy(false);
          return;
        }
        pinnedRef.current = null;
      }
      setBusy(true);
      const res = await service.generate3D(molfile);
      if (req !== requestRef.current) return;
      setError(null);
      setBusy(false);
      if (!res) {
        setMolecule(null);
        setCurrent(null);
        setChargeOverride(null);
        setMultOverride(null);
        return;
      }
      const next: MoleculeData = {
        name: '',
        atoms: res.molecule.atoms,
        bonds: res.molecule.bonds,
        coords: res.molecule.coords,
        totalCharge: 0,
        multiplicity: 1,
        source: { kind: 'board', label: t('tabs.board') },
        bondsPerceived: false,
        geometryGenerated: true,
        warnings: [...res.warnings, ...scopeWarnings(res.molecule.atoms.map((a) => a.element), false)],
      };
      setMolecule(next);
      setCurrent({ molecule: next, molfile2d: molfile, label: t('tabs.board') });
    } catch (e) {
      if (req !== requestRef.current) return;
      setBusy(false);
      setError(t('board.generateFailed', { message: sentence(errorMessage(e)) }));
    }
  }, []);

  const schedule = useCallback(() => {
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => void regenerate(), REGENERATE_DELAY_MS);
  }, [regenerate]);

  const handleReady = useCallback(
    (k: Ketcher) => {
      releaseEditor.current?.();
      ketcherRef.current = k;
      // Ketcher 内部（日志、部分渲染逻辑）直接读取全局 window.ketcher，官方示例也要求在 onInit 中设置
      const host = window as unknown as { ketcher?: Ketcher };
      host.ketcher = k;
      const subscription = k.editor.subscribe('change', () => {
        setBoardNotice(null);
        schedule();
      });
      releaseEditor.current = () => {
        // Ketcher 3.7 把 change 的包装回调注册在实例的 changeEvent 上。
        k.changeEvent.remove(subscription.handler);
        if (host.ketcher === k) delete host.ketcher;
        ketcherRef.current = null;
        releaseEditor.current = null;
      };
      setReady(true);
    },
    [schedule],
  );

  useEffect(() => () => {
    requestRef.current++;
    window.clearTimeout(timerRef.current);
    releaseEditor.current?.();
  }, []);

  const applyHandoff = useCallback(
    async (h: BoardHandoff) => {
      const k = ketcherRef.current;
      clearHandoff();
      setPendingHandoff(null);
      if (!k) return;
      requestRef.current++; // 作废进行中的生成
      pinnedRef.current = { idcode: h.idcode, molecule: h.molecule };
      setMolecule(h.molecule);
      setCurrent({ molecule: h.molecule, molfile2d: h.molfile2d, label: h.label });
      setBusy(false);
      setError(null);
      setChargeOverride(h.molecule.totalCharge);
      setMultOverride(h.molecule.multiplicity);
      try {
        // 画板刚从隐藏变为可见：等两帧让 Ketcher 量到真实画布尺寸，再载入并居中结构
        await nextFrames(2);
        await k.setMolecule(h.molfile2d);
        setToast(t('board.loadedFrom', { label: h.label }));
      } catch (e) {
        setError(t('board.generateFailed', { message: sentence(errorMessage(e)) }));
      }
    },
    [clearHandoff, setCurrent],
  );

  useEffect(() => {
    if (!handoff || !ready) return;
    const k = ketcherRef.current;
    if (!k) return;
    const empty = k.editor.struct().atoms.size === 0;
    if (empty) void applyHandoff(handoff);
    else setPendingHandoff(handoff);
  }, [handoff, ready, applyHandoff]);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), TOAST_MS);
    return () => window.clearTimeout(id);
  }, [toast]);

  const warnings = molecule?.warnings ?? [];

  return (
    <>
      <div className="strip">
        <ChargeSpinFields
          charge={totalCharge}
          multiplicity={multiplicity}
          onChargeChange={setChargeOverride}
          onMultiplicityChange={setMultOverride}
          electrons={electrons}
          formalChargeSum={summary?.formalCharge}
          disabled={!molecule}
        />
        {boardNotice && <Alert tone="warning">{t('board.ketcherError', { message: boardNotice })}</Alert>}
        {warnings.length > 0 && <Alert tone="warning">{warnings.join(' ')}</Alert>}
      </div>

      <section className="panel" aria-label={t('tabs.board')}>
        <div className="panel-body">
          <KetcherBoard onReady={handleReady} onError={setBoardNotice} />
        </div>
      </section>

      <ViewerPanel molecule={molecule} emptyText={t('board.empty3d')} busy={busy} error={error} />

      {pendingHandoff && (
        <ConfirmDialog
          title={t('board.replaceTitle')}
          body={t('board.replaceBody', { label: pendingHandoff.label })}
          confirmLabel={t('common.replace')}
          cancelLabel={t('common.cancel')}
          onConfirm={() => void applyHandoff(pendingHandoff)}
          onCancel={() => {
            setPendingHandoff(null);
            clearHandoff();
          }}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}
