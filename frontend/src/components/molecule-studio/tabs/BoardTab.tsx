/** 一份受控的结构快照驱动可编辑 Ketcher 和 3Dmol。输入未改变化学结构时保留原始坐标。 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
// 只引入类型：ketcher-core 体积很大，运行时代码随画板一起懒加载，不进首屏主包
import type { Ketcher, SupportedFormat } from 'ketcher-core';
import { scopeWarnings } from '../chem/build';
import { getChemService } from '../chem/chemService';
import { atomicNumber, defaultMultiplicity, type MoleculeData } from '../chem/model';
import { parseMolfileRecord } from '../chem/parsers';
import { KetcherBoard } from '../components/board/KetcherBoard';
import { Alert } from '../components/common/Alert';
import { ChargeSpinFields } from '../components/common/ChargeSpinFields';
import { ViewerPanel } from '../components/viewer/ViewerPanel';
import { t } from '../i18n';
import { useAppStore, type BoardSnapshot } from '../store/appStore';
import type { Structure } from '../qcl/usePreview';
import { errorMessage, sentence } from '../utils/format';

/** 画板停止编辑多久后重新生成 3D（毫秒）。 */
const REGENERATE_DELAY_MS = 500;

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

interface Props {
  /** undefined 表示由用户绘制，null 表示清空，否则显示传入结构。 */
  value: Structure | null | undefined;
  onEdit: () => void;
  stale: boolean;
  tools: ReactNode;
  separator: ReactNode;
  enlarged: boolean;
  onEnlarge: () => void;
}

const EMPTY = '\n  QCL\n\n  0  0  0  0  0  0  0  0  0  0999 V2000\nM  END\n';

/** 切换来源只更新同一个 Ketcher 实例，不销毁 WebGL 视口或订阅。 */
export function BoardTab({ value, onEdit, stale, tools, separator, enlarged, onEnlarge }: Props) {
  const [editor, setEditor] = useState<Ketcher | null>(null);
  const [snapshot, setSnapshot] = useState<BoardSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);
  const [charge, setCharge] = useState<number | null>(null);
  const [mult, setMult] = useState<number | null>(null);
  const setCurrent = useAppStore((s) => s.setCurrent);
  const loaded = useRef<Structure | null>(null);
  const revision = useRef(0);
  const request = useRef(0);
  const writing = useRef(false);
  const queue = useRef(Promise.resolve());
  const timer = useRef<number>();
  const handleReady = useCallback((k: Ketcher) => setEditor(k), []);
  const onNotice = useCallback((message: string) => setNotice(message), []);

  useLayoutEffect(() => {
    if (value === undefined) return;
    window.clearTimeout(timer.current);
    request.current++;
    setSnapshot(value);
    setCharge(value?.molecule.totalCharge ?? null);
    setMult(value?.molecule.multiplicity ?? null);
    setBusy(false);
    setError('');
    setNotice('');
    if (!editor) return;
    if (!writing.current && (value === loaded.current || (value && loaded.current?.molfile2d === value.molfile2d))) {
      loaded.current = value;
      setPending(false);
      return;
    }
    const token = ++revision.current;
    writing.current = true;
    setPending(true);
    // 串行化 setMolecule，避免旧异步导入晚于新导入完成时覆盖画布。
    queue.current = queue.current.then(async () => {
      if (token !== revision.current) return;
      try {
        await editor.setMolecule(value?.molfile2d ?? EMPTY);
        if (token !== revision.current) return;
        await nextFrames(2);
        if (token === revision.current) loaded.current = value;
      } catch (err) {
        if (token === revision.current) {
          loaded.current = null;
          setError('二维结构载入失败。' + errorMessage(err));
        }
      } finally {
        if (token === revision.current) {
          writing.current = false;
          setPending(false);
        }
      }
    });
  }, [editor, value]);

  useEffect(() => {
    if (!editor) return;
    const host = window as unknown as { ketcher?: Ketcher };
    host.ketcher = editor;
    const regenerate = async (token: number) => {
      try {
        const molfile = await readBoardMolfile(editor);
        const service = getChemService();
        if (token !== request.current) return;
        const pinned = loaded.current;
        if (pinned) {
          const same = (await service.idcode(molfile)) === pinned.idcode;
          if (token !== request.current) return;
          if (same) {
            setSnapshot({ ...pinned, molfile2d: molfile });
            return;
          }
          loaded.current = null;
        }
        const res = await service.generate3D(molfile);
        if (token !== request.current) return;
        if (!res) {
          setSnapshot(null);
          setMult(null);
          setCharge(null);
          return;
        }
        const molecule: MoleculeData = {
          name: '',
          ...res.molecule,
          totalCharge: 0,
          multiplicity: 1,
          geometryGenerated: true,
          bondsPerceived: false,
          source: { kind: 'board', label: t('tabs.board') },
          warnings: [
            ...res.warnings,
            ...scopeWarnings(
              res.molecule.atoms.map((a) => a.element),
              false,
            ),
          ],
        };
        const next = { molecule, molfile2d: molfile, label: '手绘结构', idcode: res.idcode };
        loaded.current = next;
        setSnapshot(next);
        setCharge(null);
        setMult(null);
      } catch (err) {
        if (token === request.current) setError(t('board.generateFailed', { message: sentence(errorMessage(err)) }));
      } finally {
        if (token === request.current) setBusy(false);
      }
    };
    const sub = editor.editor.subscribe('change', () => {
      if (writing.current) return;
      setNotice('');
      setError('');
      setBusy(true);
      setCurrent(null);
      onEdit();
      window.clearTimeout(timer.current);
      const token = ++request.current;
      timer.current = window.setTimeout(() => void regenerate(token), REGENERATE_DELAY_MS);
    });
    return () => {
      editor.changeEvent.remove(sub.handler);
      if (host.ketcher === editor) delete host.ketcher;
      request.current++;
      revision.current++;
      writing.current = false;
      loaded.current = null;
      window.clearTimeout(timer.current);
    };
  }, [editor, onEdit, setCurrent]);

  const mol = snapshot?.molecule;
  const summary = mol ? summarize(mol) : null;
  const total = charge ?? summary?.formalCharge ?? 0;
  const electrons = summary ? summary.nuclearCharge - total : null;
  const multiplicity = mult ?? (summary?.unpaired ? summary.unpaired + 1 : defaultMultiplicity(electrons ?? 0));

  useLayoutEffect(() => {
    if (!snapshot || error || busy || pending || stale || !editor) {
      setCurrent(null);
      return;
    }
    setCurrent({ ...snapshot, molecule: { ...snapshot.molecule, totalCharge: total, multiplicity } });
    return () => setCurrent(null);
  }, [snapshot, editor, setCurrent, total, multiplicity, error, busy, pending, stale]);

  return (
    <>
      <section className="panel studio-board" aria-label="二维分子画板">
        <header className="panel-header">
          <strong className="panel-title">2D 画板</strong>
          {tools}
          <div className="panel-tools">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={onEnlarge}
              aria-label={enlarged ? '还原画板' : '放大画板'}
              title={enlarged ? '还原画板' : '放大画板'}
            >
              {enlarged ? '还原' : '放大'}
            </button>
          </div>
        </header>
        <div className="panel-body" aria-busy={pending}>
          <KetcherBoard onReady={handleReady} onError={onNotice} />
          {pending && <div className="studio-loading">正在载入结构…</div>}
        </div>
        <div className="studio-properties">
          <ChargeSpinFields
            charge={total}
            multiplicity={multiplicity}
            electrons={electrons}
            formalChargeSum={summary?.formalCharge}
            disabled={!mol || pending || busy}
            onChargeChange={(v) => {
              onEdit();
              setCharge(v);
            }}
            onMultiplicityChange={(v) => {
              onEdit();
              setMult(v);
            }}
          />
          {notice && <Alert tone="warning">{notice}</Alert>}
          {mol?.warnings.length ? <Alert tone="warning">{mol.warnings.join(' ')}</Alert> : null}
        </div>
      </section>
      {separator}
      <ViewerPanel molecule={mol ?? null} emptyText={t('board.empty3d')} busy={busy} error={error || null} />
    </>
  );
}
