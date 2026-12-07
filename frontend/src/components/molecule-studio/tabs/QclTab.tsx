import { useEffect, useId, useMemo, useState } from 'react';
import { buildMolecule } from '../chem/build';
import { getChemService } from '../chem/chemService';
import type { MoleculeData } from '../chem/model';
import { writeMolfile } from '../chem/parsers';
import { AlertIcon, EditIcon, InfoIcon } from '../components/common/icons';
import { CodeEditor } from '../components/qcl/CodeEditor';
import { ParamControl } from '../components/qcl/ParamControl';
import { Structure2DPanel } from '../components/viewer/Structure2DPanel';
import { ViewerPanel } from '../components/viewer/ViewerPanel';
import { t } from '../i18n';
import { parseQcl, type QclMolecule } from '../qcl/parser';
import { QCL_SAMPLES } from '../samples';
import { useAppStore } from '../store/appStore';
import { errorMessage, sentence, subscriptFormula } from '../utils/format';

/** 停止输入多久后解析（毫秒）。 */
const PARSE_DELAY_MS = 500;

interface Preview {
  svg: string;
  molfile2d: string;
  idcode: string;
  /** 这张 2D 图对应的结构（用来判断它是否属于当前分子） */
  topology: MoleculeData;
}

/** 右侧预览区显示的内容：当前解析结果，或代码出错时保留的上一次成功结果。 */
interface ViewSnapshot {
  molecule: MoleculeData;
  svg: string | null;
  label: string;
  basis: string | null;
  charge: number;
  spin: number;
  unit: string;
}

function toMolecule(m: QclMolecule): MoleculeData | null {
  if (!m.structure) return null;
  return buildMolecule(m.structure, {
    totalCharge: m.charge,
    multiplicity: m.spin + 1,
    sourceKind: 'qcl',
    sourceLabel: t('qcl.lineValue', { line: m.line }),
  });
}

/**
 * 标签 2：QCL 代码 → 2D 结构 + 3D 预览。
 * 静态解析代码中的 qcl.Molecule(...)，不运行代码。参数（如键长）可用滑块调整：
 * 3D 随滑块更新；2D 保持默认参数下的成键关系。
 */
export default function QclTab() {
  const ids = useId();
  const sendToBoard = useAppStore((s) => s.sendToBoard);
  const qclDraft = useAppStore((s) => s.qclDraft);
  const [code, setCode] = useState('');
  const [source, setSource] = useState('');
  const [values, setValues] = useState<Record<string, number>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  /** 上一次成功解析并显示的结果：代码出错或暂时没有可显示的分子时继续显示它 */
  const [lastGood, setLastGood] = useState<ViewSnapshot | null>(null);

  // Agent 推送的 QCL 代码：写入编辑器（nonce 变化时触发）。
  useEffect(() => {
    if (qclDraft) setCode(qclDraft.text);
  }, [qclDraft?.nonce]);

  useEffect(() => {
    const id = window.setTimeout(() => setSource(code), PARSE_DELAY_MS);
    return () => window.clearTimeout(id);
  }, [code]);

  // 默认参数下的解析结果：提供参数列表与成键关系（拓扑）
  const base = useMemo(() => parseQcl(source), [source]);
  const paramKey = base.parameters.map((p) => `${p.name}:${p.defaultValue}:${p.values?.join(',') ?? ''}`).join('|');
  useEffect(() => setValues({}), [paramKey]);
  // 当前滑块取值下的解析结果：提供 3D 坐标
  const current = useMemo(() => parseQcl(source, values), [source, values]);

  const selected =
    current.molecules.find((m) => m.id === selectedId) ??
    current.molecules.find((m) => m.structure) ??
    current.molecules[0] ??
    null;
  const selectedBase = selected ? (base.molecules.find((m) => m.id === selected.id) ?? null) : null;

  // 2D 结构与成键关系取默认参数下的结构（拖动滑块时不变）；默认参数缺失时才用当前取值
  const baseTopology = useMemo(() => (selectedBase?.structure ? toMolecule(selectedBase) : null), [selectedBase]);
  const fallbackTopology = useMemo(
    () => (!selectedBase?.structure && selected?.structure ? toMolecule(selected) : null),
    [selectedBase, selected],
  );
  const topology = baseTopology ?? fallbackTopology;

  const molecule3d = useMemo((): MoleculeData | null => {
    if (!selected?.structure) return null;
    const sameAtoms =
      topology &&
      topology.atoms.length === selected.structure.atoms.length &&
      topology.atoms.every((a, i) => a.element === selected.structure!.atoms[i].element);
    if (topology && sameAtoms) return { ...topology, coords: selected.structure.coords };
    return toMolecule(selected);
  }, [topology, selected]);

  useEffect(() => {
    if (!topology) {
      setPreview(null);
      setBusy(false);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    setBusy(true);
    setPreviewError(null);
    getChemService()
      .to2D(writeMolfile(topology))
      .then((r) => {
        if (cancelled) return;
        setPreview({ svg: r.svg, molfile2d: r.molfile, idcode: r.idcode, topology });
        setBusy(false);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setBusy(false);
        setPreviewError(sentence(errorMessage(e)));
      });
    return () => {
      cancelled = true;
    };
  }, [topology]);

  const label = selected ? t('qcl.editLabel', { line: selected.line, formula: selected.formula ?? '—' }) : '';
  // 2D 图只有属于当前结构时才算数（避免显示上一个分子的图）
  const currentPreview = preview && topology && preview.topology === topology ? preview : null;
  const live: ViewSnapshot | null =
    selected && molecule3d
      ? {
          molecule: molecule3d,
          svg: currentPreview?.svg ?? null,
          label,
          basis: selected.basis,
          charge: selected.charge,
          spin: selected.spin,
          unit: selected.unit,
        }
      : null;

  // 记住最近一次完整（含 2D 图）的成功结果。
  // live 每次渲染都是新对象，所以依赖写成决定它的那几个值，避免反复触发。
  useEffect(() => {
    if (live && live.svg) setLastGood(live);
  }, [molecule3d, currentPreview, selected, label]);

  // 清空代码表示重新开始：不再保留旧结果
  useEffect(() => {
    if (source.trim() === '') setLastGood(null);
  }, [source]);

  // 代码出错、缺少分子定义或参数缺值时，继续显示上一次成功的结果
  const stale = !live && source.trim() !== '' && lastGood !== null;
  const view = live ?? (stale ? lastGood : null);

  const editInBoard = () => {
    if (!currentPreview || !molecule3d) return;
    sendToBoard({ molfile2d: currentPreview.molfile2d, idcode: currentPreview.idcode, molecule: molecule3d, label });
  };

  const counts = {
    error: current.diagnostics.filter((d) => d.severity === 'error').length,
    warning: current.diagnostics.filter((d) => d.severity === 'warning').length,
  };

  return (
    <>
      <div className="column">
        <section className="panel grow" aria-label={t('qcl.editorLabel')}>
          <header className="panel-header">
            <span className="panel-title">{t('tabs.qcl')}</span>
            <div className="panel-tools">
              <select
                className="select"
                aria-label={t('qcl.samples')}
                value=""
                onChange={(e) => {
                  const s = QCL_SAMPLES.find((x) => x.fileName === e.target.value);
                  if (s) {
                    setCode(s.content);
                    setSource(s.content);
                    setSelectedId(null);
                  }
                }}
              >
                <option value="" disabled>
                  {t('qcl.samplesPlaceholder')}
                </option>
                {QCL_SAMPLES.map((s) => (
                  <option key={s.fileName} value={s.fileName}>
                    {s.label}
                  </option>
                ))}
              </select>
              <button type="button" className="btn btn-ghost" disabled={!code} onClick={() => setCode('')}>
                {t('qcl.clear')}
              </button>
            </div>
          </header>
          <div className="panel-body">
            <CodeEditor value={code} onChange={setCode} label={t('qcl.editorLabel')} placeholder={t('qcl.placeholder')} />
          </div>
          <footer className="panel-footer">
            <span>{t('qcl.staticNote')}</span>
          </footer>
        </section>

        <section className="card" aria-labelledby={`${ids}-params`}>
          <div className="card-head">
            <h3 className="card-title" id={`${ids}-params`}>
              {t('qcl.params')}
            </h3>
            {base.parameters.length > 0 && (
              <button type="button" className="btn btn-ghost" disabled={Object.keys(values).length === 0} onClick={() => setValues({})}>
                {t('qcl.paramsReset')}
              </button>
            )}
          </div>
          {base.parameters.length === 0 ? (
            <p className="param-empty">{source.trim() ? t('qcl.paramsNone') : t('qcl.paramsEmpty')}</p>
          ) : (
            <div className="param-list">
              {base.parameters.map((p) => (
                <ParamControl
                  key={p.name}
                  param={p}
                  value={values[p.name] ?? p.defaultValue ?? undefined}
                  onChange={(v) => setValues((prev) => ({ ...prev, [p.name]: v }))}
                />
              ))}
            </div>
          )}
        </section>

        {current.diagnostics.length > 0 && (
          <section className="card diag-card" aria-labelledby={`${ids}-diag`}>
            <h3 className="card-title" id={`${ids}-diag`}>
              {t('qcl.diagnostics')}
              {(counts.error > 0 || counts.warning > 0) && (
                <span className="hint">{t('qcl.diagnosticCounts', { e: counts.error, w: counts.warning })}</span>
              )}
            </h3>
            <ul className="diag-list">
              {current.diagnostics.map((d, i) => (
                <li key={i} className={`diag diag-${d.severity}`}>
                  {d.severity === 'info' ? <InfoIcon size={14} /> : <AlertIcon size={14} />}
                  <span>{t('qcl.diagnosticLine', { line: d.line, message: d.message })}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <div className="preview-area stacked">
        <div className="area-header">
          {current.molecules.length > 1 ? (
            <select
              className="select"
              aria-label={t('qcl.molecule')}
              value={selected?.id ?? ''}
              onChange={(e) => setSelectedId(e.target.value)}
            >
              {current.molecules.map((m) => (
                <option key={m.id} value={m.id}>
                  {t('qcl.moleculeOption', {
                    line: m.line,
                    formula: m.formula ? subscriptFormula(m.formula) : '—',
                    basis: m.basis ?? '—',
                  })}
                </option>
              ))}
            </select>
          ) : (
            <span className="area-title">{view ? view.label : t('tabs.qcl')}</span>
          )}
          {view && (
            <dl className="kv-inline">
              <dt>{t('qcl.basis')}</dt>
              <dd className="mono">{view.basis ?? '—'}</dd>
              <dt>{t('qcl.charge')}</dt>
              <dd className="mono">{view.charge}</dd>
              <dt>spin</dt>
              <dd className="mono" title={t('qcl.spinHint')}>
                {t('qcl.spinValue', { spin: view.spin, mult: view.spin + 1 })}
              </dd>
              <dt>{t('qcl.unit')}</dt>
              <dd className="mono">{view.unit}</dd>
            </dl>
          )}
          {stale && (
            <p className="stale-note" role="status">
              <AlertIcon size={14} />
              {t('qcl.staleNote')}
            </p>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={!live || !currentPreview || busy}
            title={stale ? t('qcl.staleEditHint') : undefined}
            onClick={editInBoard}
          >
            <EditIcon />
            {t('common.editInBoard')}
          </button>
        </div>
        <Structure2DPanel
          svg={view?.svg ?? null}
          emptyText={t('qcl.empty2d')}
          busy={busy && !stale}
          error={stale ? null : previewError}
          label={view?.label ?? ''}
        />
        <ViewerPanel molecule={view?.molecule ?? null} emptyText={t('qcl.empty3d')} />
      </div>
    </>
  );
}
