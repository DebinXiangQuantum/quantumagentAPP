import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { buildMolecule } from '../chem/build';
import { getChemService } from '../chem/chemService';
import { defaultMultiplicity, electronCount, moleculeFormula, type MoleculeData } from '../chem/model';
import {
  FORMAT_LABELS,
  MAX_FILE_BYTES,
  parseStructureFile,
  SUPPORTED_EXTENSIONS,
  writeMolfile,
  type FileFormat,
  type ParsedStructure,
} from '../chem/parsers';
import { Alert } from '../components/common/Alert';
import { ChargeSpinFields } from '../components/common/ChargeSpinFields';
import { EditIcon, UploadIcon } from '../components/common/icons';
import { Structure2DPanel } from '../components/viewer/Structure2DPanel';
import { ViewerPanel } from '../components/viewer/ViewerPanel';
import { t } from '../i18n';
import { SAMPLE_FILES } from '../samples';
import { useAppStore } from '../store/appStore';
import { errorMessage, formatBytes, readFileText, sentence, subscriptFormula } from '../utils/format';

interface LoadedFile {
  name: string;
  format: FileFormat;
  structures: ParsedStructure[];
  warnings: string[];
}

interface Preview {
  svg: string;
  molfile2d: string;
  idcode: string;
  /** 用于 3D 显示的分子（2D 文件时为自动生成的 3D 结构） */
  molecule: MoleculeData;
}

/** 标签 3：上传 3D 结构文件 → 2D 结构 + 3D 预览。 */
export function UploadTab() {
  const ids = useId();
  const sendToBoard = useAppStore((s) => s.sendToBoard);
  const uploadDraft = useAppStore((s) => s.uploadDraft);
  const clearUploadDraft = useAppStore((s) => s.clearUploadDraft);
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [index, setIndex] = useState(0);
  const [chargeOverride, setChargeOverride] = useState<number | null>(null);
  const [multOverride, setMultOverride] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const structure = file?.structures[index] ?? null;

  const buildResult = useMemo(() => {
    if (!file || !structure) return { mol: null, error: null };
    try {
      const mol = buildMolecule(structure, {
        totalCharge: chargeOverride ?? undefined,
        multiplicity: multOverride ?? undefined,
        sourceLabel: file.name,
      });
      return { mol, error: null };
    } catch (e) {
      return { mol: null, error: sentence(errorMessage(e)) };
    }
  }, [file, structure, chargeOverride, multOverride]);
  const built = buildResult.mol;

  useEffect(() => {
    if (!built || !structure) return;
    let cancelled = false;
    setBusy(true);
    setPreviewError(null);
    (async () => {
      const service = getChemService();
      let mol3d = built;
      if (structure.is2D) {
        const gen = await service.generate3D(writeMolfile(built, '2D'));
        if (gen) {
          const unpaired = gen.molecule.atoms.reduce((s, a) => s + a.radical, 0);
          mol3d = {
            ...built,
            atoms: gen.molecule.atoms,
            bonds: gen.molecule.bonds,
            coords: gen.molecule.coords,
            multiplicity:
              multOverride ??
              (unpaired > 0 ? unpaired + 1 : defaultMultiplicity(electronCount(gen.molecule.atoms, built.totalCharge))),
            geometryGenerated: true,
            warnings: [...built.warnings, t('upload.generated3dFrom2d'), ...gen.warnings],
          };
        }
      }
      const two = await service.to2D(writeMolfile(mol3d));
      if (cancelled) return;
      setPreview({ svg: two.svg, molfile2d: two.molfile, idcode: two.idcode, molecule: mol3d });
      setBusy(false);
    })().catch((e: unknown) => {
      if (cancelled) return;
      setBusy(false);
      setPreviewError(sentence(errorMessage(e)));
    });
    return () => {
      cancelled = true;
    };
  }, [built, structure, multOverride]);

  const loadText = useCallback((name: string, text: string) => {
    try {
      const out = parseStructureFile(name, text);
      setFile({ name, format: out.format, structures: out.structures, warnings: out.warnings });
      setIndex(0);
      setChargeOverride(null);
      setMultOverride(null);
      setError(null);
    } catch (e) {
      setError(`${t('upload.parseFailed', { name, message: sentence(errorMessage(e)) })}${t('upload.keepPreview')}`);
    }
  }, []);

  // Agent 推送的结构文件：按真实文件载入本标签（文件信息 + 2D/3D 预览）。
  useEffect(() => {
    if (!uploadDraft) return;
    loadText(uploadDraft.fileName, uploadDraft.content);
    setNotice(t('upload.fromAgent', { name: uploadDraft.fileName }));
    clearUploadDraft();
  }, [uploadDraft, clearUploadDraft, loadText]);

  const handleFiles = useCallback(
    async (files: FileList | null) => {
      const f = files?.[0];
      if (!f) return;
      setNotice(files && files.length > 1 ? t('upload.onlyFirst', { name: f.name }) : null);
      if (f.size > MAX_FILE_BYTES) {
        setError(`${t('upload.tooLarge', { name: f.name, size: formatBytes(f.size) })}${t('upload.keepPreview')}`);
        return;
      }
      let text: string;
      try {
        text = await readFileText(f);
      } catch {
        setError(`${t('upload.readFailed', { name: f.name })}${t('upload.keepPreview')}`);
        return;
      }
      loadText(f.name, text);
    },
    [loadText],
  );

  const shown = preview?.molecule ?? built;
  const totalCharge = built?.totalCharge ?? 0;
  const multiplicity = (structure?.is2D ? preview?.molecule.multiplicity : built?.multiplicity) ?? 1;
  const electrons = shown ? electronCount(shown.atoms, totalCharge) : null;
  const warnings = [...(file?.warnings ?? []), ...(shown?.warnings ?? [])];
  const multi = (file?.structures.length ?? 0) > 1;
  const label = file ? (multi ? `${file.name} · ${t('upload.moleculeOption', { i: index + 1, name: structure?.name || '—' })}` : file.name) : '';

  const editInBoard = () => {
    if (!preview || !built) return;
    sendToBoard({
      molfile2d: preview.molfile2d,
      idcode: preview.idcode,
      molecule: { ...preview.molecule, totalCharge, multiplicity },
      label,
    });
  };

  return (
    <>
      <div className="column column-scroll">
        <label
          className="dropzone"
          data-dragging={dragging}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void handleFiles(e.dataTransfer.files);
          }}
        >
          <UploadIcon size={28} className="icon" />
          <span className="dropzone-title">{dragging ? t('upload.dropActive') : t('upload.dropTitle')}</span>
          <span className="hint">{t('upload.dropHint')}</span>
          <input
            type="file"
            className="visually-hidden"
            accept={SUPPORTED_EXTENSIONS.join(',')}
            aria-label={t('upload.dropTitle')}
            onChange={(e) => {
              void handleFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </label>

        <div className="field">
          <label className="field-label" htmlFor={`${ids}-sample`}>
            {t('upload.samples')}
          </label>
          <select
            id={`${ids}-sample`}
            className="select"
            value=""
            onChange={(e) => {
              const s = SAMPLE_FILES.find((x) => x.fileName === e.target.value);
              if (s) loadText(s.fileName, s.content);
            }}
          >
            <option value="" disabled>
              {t('upload.samplesPlaceholder')}
            </option>
            {SAMPLE_FILES.map((s) => (
              <option key={s.fileName} value={s.fileName}>
                {s.label}
              </option>
            ))}
          </select>
        </div>

        {error && <Alert tone="danger">{error}</Alert>}
        {buildResult.error && <Alert tone="danger">{buildResult.error}</Alert>}
        {notice && <Alert tone="info">{notice}</Alert>}

        {file && structure && (
          <section className="card" aria-labelledby={`${ids}-info`}>
            <h3 className="card-title" id={`${ids}-info`}>
              {t('upload.fileInfo')}
            </h3>
            <dl className="kv">
              <dt>{t('upload.fileName')}</dt>
              <dd title={file.name}>{file.name}</dd>
              <dt>{t('upload.format')}</dt>
              <dd>{FORMAT_LABELS[file.format]}</dd>
              <dt>{t('common.atoms')}</dt>
              <dd className="mono">{shown?.atoms.length ?? structure.atoms.length}</dd>
              <dt>{t('common.formula')}</dt>
              <dd className="mono">{shown ? subscriptFormula(moleculeFormula(shown)) : '—'}</dd>
            </dl>
            {multi && (
              <div className="field spaced">
                <label className="field-label" htmlFor={`${ids}-index`}>
                  {t('upload.moleculeIndex')} · {t('upload.multiHint', { n: file.structures.length })}
                </label>
                <select
                  id={`${ids}-index`}
                  className="select"
                  value={index}
                  onChange={(e) => {
                    setIndex(Number(e.target.value));
                    setChargeOverride(null);
                    setMultOverride(null);
                  }}
                >
                  {file.structures.map((s, i) => (
                    <option key={i} value={i}>
                      {t('upload.moleculeOption', { i: i + 1, name: s.name || '—' })}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </section>
        )}

        {file && built && (
          <section className="card">
            <ChargeSpinFields
              charge={totalCharge}
              multiplicity={multiplicity}
              onChargeChange={setChargeOverride}
              onMultiplicityChange={setMultOverride}
              electrons={electrons}
            />
          </section>
        )}

        {warnings.length > 0 && (
          <Alert tone="warning" title={t('upload.warnings')}>
            <ul>
              {warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </Alert>
        )}
      </div>

      <div className="preview-area side-by-side">
        <div className="area-header">
          <span className="area-title" title={label}>
            {label || t('tabs.upload')}
          </span>
          <button type="button" className="btn btn-primary" disabled={!preview || busy} onClick={editInBoard}>
            <EditIcon />
            {t('common.editInBoard')}
          </button>
        </div>
        <Structure2DPanel
          svg={preview?.svg ?? null}
          emptyText={t('upload.empty2d')}
          busy={busy}
          error={previewError}
          label={label}
        />
        <ViewerPanel molecule={preview?.molecule ?? null} emptyText={t('upload.empty3d')} busy={busy} error={previewError} />
      </div>
    </>
  );
}
