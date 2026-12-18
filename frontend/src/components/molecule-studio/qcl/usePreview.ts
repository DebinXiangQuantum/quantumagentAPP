/** 对左侧 QCL 作静态分析。仅拓扑变化重排 2D，参数预览只更新三维坐标。 */
import { useEffect, useMemo, useState } from 'react';
import { buildMolecule } from '../chem/build';
import { getChemService } from '../chem/chemService';
import { writeMolfile } from '../chem/parsers';
import { t } from '../i18n';
import { errorMessage } from '../utils/format';
import { parseQcl, type QclMolecule } from './parser';
import type { BoardHandoff } from '../store/appStore';

export type Structure = Omit<BoardHandoff, 'nonce'>;

/** 解析分子用的 spin 为 2S，画板需要多重度 2S+1。 */
function build(m: QclMolecule | null) {
  if (!m?.structure) return null;
  return buildMolecule(m.structure, {
    totalCharge: m.charge,
    multiplicity: m.spin + 1,
    sourceKind: 'qcl',
    sourceLabel: t('qcl.lineValue', { line: m.line }),
  });
}

/** 代码变动后稍作等待，作废旧的二维转换，不清空上一次可用结果。 */
export function usePreview(code: string) {
  const [source, setSource] = useState(code);
  const [parameters, setParameters] = useState<Record<string, number>>({});
  const [id, setId] = useState('');
  const [picture, setPicture] = useState<{
    topology: NonNullable<ReturnType<typeof build>>;
    idcode: string;
    molfile: string;
  } | null>(null);
  const [error, setError] = useState('');
  const base = useMemo(() => parseQcl(source), [source]);
  const current = useMemo(() => parseQcl(source, parameters), [source, parameters]);
  const selected =
    current.molecules.find((m) => m.id === id) ??
    current.molecules.find((m) => m.structure) ??
    current.molecules[0] ??
    null;
  const defaultMol = selected ? base.molecules.find((m) => m.id === selected.id) : null;
  const original = defaultMol?.structure ? defaultMol : selected;
  const topology = useMemo(() => build(original), [original]);
  const coords = selected?.structure;
  const molecule = useMemo(() => {
    if (!coords || !topology) return null;
    const compatible =
      topology.atoms.length === coords.atoms.length &&
      topology.atoms.every((a, i) => a.element === coords.atoms[i].element);
    return compatible ? { ...topology, coords: coords.coords } : build(selected);
  }, [selected, topology, coords]);
  useEffect(() => {
    if (code === source) return;
    const timer = window.setTimeout(
      () => {
        setSource(code);
        setParameters({});
      },
      code.trim() ? 320 : 0,
    );
    return () => window.clearTimeout(timer);
  }, [code, source]);
  useEffect(() => {
    let valid = true;
    setError('');
    if (!topology) {
      setPicture(null);
      return;
    }
    void getChemService()
      .to2D(writeMolfile(topology))
      .then((result) => {
        if (valid) setPicture({ topology, idcode: result.idcode, molfile: result.molfile });
      })
      .catch((err) => {
        if (valid) setError(errorMessage(err));
      });
    return () => {
      valid = false;
    };
  }, [topology]);
  const ready = source === code;
  const structure = useMemo<Structure | null>(() => {
    if (!ready || !selected || !molecule || !picture || picture.topology !== topology) return null;
    return {
      molecule,
      molfile2d: picture.molfile,
      idcode: picture.idcode,
      label: t('qcl.editLabel', { line: selected.line, formula: selected.formula ?? '—' }),
    };
  }, [selected, molecule, topology, picture, ready]);
  const [last, setLast] = useState<{ structure: Structure; selected: QclMolecule } | null>(null);
  useEffect(() => {
    if (structure && selected) setLast({ structure, selected });
    else if (!code.trim()) setLast(null);
  }, [code, selected, structure]);
  const view = code.trim() ? (structure ?? last?.structure ?? null) : null;
  return {
    current,
    parameters,
    setParameters,
    setId,
    selected,
    shown: structure ? selected : last?.selected,
    structure: view,
    stale: !!(ready && view && !molecule),
    busy: !ready || !!(molecule && !structure && !error),
    error,
    reset: () => {
      setId('');
      setParameters({});
    },
  };
}
export type Preview = ReturnType<typeof usePreview>;
