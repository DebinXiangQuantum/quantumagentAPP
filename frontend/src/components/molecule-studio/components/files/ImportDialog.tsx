/**
 * 紧凑文件导入弹窗：拖放/选择/内置示例、文件信息和多帧选择。
 * Props：关闭由父级控制；onImport 仅提交解析文件与帧号，父级负责替换确认与 prepareStructure。
 * 本组件不修改画板，不在解析阶段生成 3D；错误时保持文件信息并阻止误导入。
 */
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { FORMAT_LABELS, MAX_FILE_BYTES, SUPPORTED_EXTENSIONS } from '../../chem/parsers';
import { moleculeFormula } from '../../chem/model';
import { SAMPLE_FILES } from '../../samples';
import { errorMessage, formatBytes, readFileText, subscriptFormula } from '../../utils/format';
import { parseStudioFile, type StructureFile } from './utils';
import './files.css';

export { parseStudioFile, prepareStructure } from './utils';
export type { StructureFile } from './utils';
export interface ImportDialogProps {
  onClose: () => void;
  onImport: (file: StructureFile, index: number) => void;
  initial?: { fileName: string; content: string };
}

/** 保持弹窗内键盘焦点；Esc 只关闭当前文件弹窗。 */
function handleDialogKey(event: KeyboardEvent<HTMLElement>, onClose: () => void): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    onClose();
    return;
  }
  if (event.key !== 'Tab') return;
  const controls = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]',
    ),
  );
  const first = controls[0];
  const last = controls[controls.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}

/** 在原工作台作用域内渲染；挂载时聚焦，卸载时恢复调用者焦点。 */
export function ImportDialog({ onClose, onImport, initial }: ImportDialogProps) {
  const id = useId();
  const dialog = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const [file, setFile] = useState<StructureFile | null>(null);
  const [index, setIndex] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [dragging, setDragging] = useState(false);

  const loadText = useCallback((name: string, content: string) => {
    ++request.current;
    setReading(false);
    try {
      const parsed = parseStudioFile(name, content);
      setFile(parsed);
      setIndex(0);
      setSize(new TextEncoder().encode(content).byteLength);
      setError(null);
    } catch (reason) {
      setError(`无法导入 ${name}：${errorMessage(reason)}`);
    }
  }, []);

  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => {
      ++request.current;
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    if (initial) {
      setNotice('已载入提供的结构文件。');
      loadText(initial.fileName, initial.content);
    }
  }, [initial?.fileName, initial?.content, loadText]);

  /** 文件读取期间阻止旧结构导入；晚到的旧读取不得覆盖更新的示例或文件。 */
  const readFiles = async (files: FileList | null): Promise<void> => {
    const selected = files?.[0];
    if (!selected) return;
    const ticket = ++request.current;
    setNotice(files && files.length > 1 ? `一次导入一个文件，本次读取 ${selected.name}。` : null);
    setReading(false);
    if (selected.size > MAX_FILE_BYTES) {
      setError('文件超过 1 MB 上限，请选择较小的结构文件。');
      return;
    }
    setReading(true);
    setError(null);
    try {
      const content = await readFileText(selected);
      if (ticket === request.current) loadText(selected.name, content);
    } catch (reason) {
      if (ticket === request.current) {
        setReading(false);
        setError(`读取文件失败：${errorMessage(reason)}`);
      }
    }
  };

  const structure = file?.structures[index];
  return (
    <div className="studio-files-backdrop">
      <section
        ref={dialog}
        className="studio-import-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-hint`}
        onKeyDown={(event) => handleDialogKey(event, onClose)}
      >
        <header className="studio-files-header">
          <h2 id={`${id}-title`}>导入分子</h2>
          <button type="button" className="btn btn-ghost" aria-label="关闭导入窗口" onClick={onClose}>
            ×
          </button>
        </header>
        <div className="studio-files-body">
          <p className="hint" id={`${id}-hint`}>
            选择结构后导入到画板。支持多帧文件，先选择要使用的帧。
          </p>
          <div
            className="studio-file-drop"
            data-dragging={dragging}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              void readFiles(event.dataTransfer.files);
            }}
          >
            <span>{dragging ? '松开以读取文件' : '拖放结构文件到此处'}</span>
            <button type="button" className="btn" onClick={() => input.current?.click()}>
              选择文件
            </button>
            <span className="hint">XYZ、PDB、MOL2、SDF、MOL · 最大 1 MB</span>
            <input
              ref={input}
              className="studio-file-input"
              type="file"
              accept={SUPPORTED_EXTENSIONS.join(',')}
              aria-label="结构文件"
              onChange={(event) => {
                void readFiles(event.target.files);
                event.target.value = '';
              }}
            />
          </div>
          <label className="field" htmlFor={`${id}-sample`}>
            <span className="field-label">试用示例</span>
            <select
              id={`${id}-sample`}
              className="select"
              value=""
              onChange={(event) => {
                const sample = SAMPLE_FILES.find((s) => s.fileName === event.target.value);
                if (sample) {
                  setNotice('已载入内置示例。');
                  loadText(sample.fileName, sample.content);
                }
              }}
            >
              <option value="" disabled>
                选择一个示例…
              </option>
              {SAMPLE_FILES.map((sample) => (
                <option key={sample.fileName} value={sample.fileName}>
                  {sample.label}
                </option>
              ))}
            </select>
          </label>
          {reading && (
            <p className="hint" role="status">
              正在读取文件…
            </p>
          )}
          {notice && (
            <p className="hint" role="status">
              {notice}
            </p>
          )}
          {error && (
            <p className="studio-files-error" role="alert">
              {error}
              {file ? ' 先前文件仍保留，请重新选择有效文件后导入。' : ''}
            </p>
          )}
          {file && structure && (
            <section className="studio-file-info" aria-label="文件信息">
              <dl>
                <dt>文件</dt>
                <dd title={file.name}>{file.name}</dd>
                <dt>格式 / 大小</dt>
                <dd>
                  {FORMAT_LABELS[file.format]} · {size === null ? '—' : formatBytes(size)}
                </dd>
                <dt>分子式 / 原子</dt>
                <dd>
                  {subscriptFormula(moleculeFormula(structure))} · {structure.atoms.length}
                </dd>
                <dt>坐标</dt>
                <dd>{structure.is2D ? '二维 · 导入时生成 3D' : '三维 · 保留原始坐标'}</dd>
              </dl>
              {file.structures.length > 1 && (
                <label className="field" htmlFor={`${id}-frame`}>
                  <span className="field-label">结构 / 帧</span>
                  <select
                    id={`${id}-frame`}
                    className="select"
                    value={index}
                    onChange={(event) => setIndex(Number(event.target.value))}
                  >
                    {file.structures.map((frame, i) => (
                      <option key={i} value={i}>
                        {i + 1} / {file.structures.length} · {frame.name || '未命名结构'}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {file.warnings.length > 0 && (
                <ul className="studio-files-warnings">
                  {file.warnings.map((warning, i) => (
                    <li key={i}>{warning}</li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>
        <footer className="studio-files-footer">
          <button className="btn" type="button" onClick={onClose}>
            取消
          </button>
          <button
            className="btn btn-primary"
            type="button"
            disabled={!structure || !!error || reading}
            onClick={() => {
              if (file && structure && !error && !reading) {
                try {
                  onImport(file, index);
                } catch (reason) {
                  setError(errorMessage(reason));
                }
              }
            }}
          >
            导入到画板
          </button>
        </footer>
      </section>
    </div>
  );
}
