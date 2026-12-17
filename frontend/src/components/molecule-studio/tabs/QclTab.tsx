/** 左侧源码编辑区。预览参数是临时取值，执行时始终提交编辑器原文。 */
import { useState } from 'react';
import { CodeEditor } from '../components/qcl/CodeEditor';
import { ParamControl } from '../components/qcl/ParamControl';
import { QCL_SAMPLES } from '../samples';
import type { Preview } from '../qcl/usePreview';
import { t } from '../i18n';
import { subscriptFormula } from '../utils/format';

interface Props {
  preview: Preview;
  code: string;
  change: (next: string) => void;
  sample: (next: string) => void;
  run: () => void;
  modify: () => void;
  running: boolean;
  stopping: boolean;
  repeat: boolean;
  detached: boolean;
  collapse: () => void;
}

/** 同时支持 Agent 交付、程序库和手动输入。 */
export default function QclTab({
  preview,
  code,
  change,
  sample,
  run,
  modify,
  running,
  stopping,
  repeat,
  detached,
  collapse,
}: Props) {
  const { current, parameters, selected, shown } = preview;
  const [show, setShow] = useState(true);
  const adjusted = Object.keys(parameters).length > 0;
  return (
    <section className="panel studio-program" aria-label={t('qcl.editorLabel')}>
      <header className="panel-header">
        <div className="studio-title">
          <strong>QCL</strong>
          <select
            className="select"
            value=""
            aria-label={t('qcl.samples')}
            onChange={(e) => {
              const file = QCL_SAMPLES.find((f) => f.fileName === e.target.value);
              if (file) sample(file.content);
            }}
          >
            <option value="" disabled>
              示例程序
            </option>
            {['有机分子与材料', '基础计算'].map((name, i) => (
              <optgroup key={name} label={name}>
                {QCL_SAMPLES.filter((f) => f.fileName.startsWith('organic_') === (i === 0)).map((f) => (
                  <option value={f.fileName} key={f.fileName}>
                    {f.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
        <div className="panel-tools">
          <button className="btn btn-ghost" onClick={modify}>
            {code.trim() ? '让 Agent 修改' : '让 Agent 写代码'}
          </button>
          <button
            className={'btn ' + (running ? 'studio-stop' : 'btn-primary')}
            disabled={running ? stopping : !code.trim()}
            onClick={run}
          >
            <span aria-hidden="true">{running ? '■' : '▶'}</span>
            {running ? (stopping ? '正在停止' : '停止运行') : repeat ? '重新运行' : '运行代码'}
          </button>
          <button className="btn btn-ghost" aria-label="收起代码区" title="收起代码区" onClick={collapse}>
            ‹
          </button>
        </div>
      </header>
      <div className="panel-body">
        <CodeEditor
          value={code}
          onChange={change}
          label={t('qcl.editorLabel')}
          placeholder="从对话打开 QCL，选择示例程序，或让 Agent 编写代码…"
        />
      </div>
      {current.diagnostics.length > 0 && code.trim() && (
        <ul className="diag-list studio-diagnostics">
          {current.diagnostics.map((d, i) => (
            <li key={i} className={'diag diag-' + d.severity}>
              {t('qcl.diagnosticLine', { line: d.line, message: d.message })}
            </li>
          ))}
        </ul>
      )}
      {show && current.parameters.length > 0 && (
        <div className="param-list studio-params">
          {current.parameters.map((p) => (
            <ParamControl
              key={p.name}
              param={p}
              value={parameters[p.name] ?? p.defaultValue ?? undefined}
              onChange={(v) => preview.setParameters((old) => ({ ...old, [p.name]: v }))}
            />
          ))}
        </div>
      )}
      <footer className="panel-footer">
        <div className="studio-foot-info">
          {current.molecules.length > 1 && (
            <select
              className="select"
              aria-label={t('qcl.molecule')}
              value={selected?.id ?? ''}
              onChange={(e) => preview.setId(e.target.value)}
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
          )}
          {shown && (
            <>
              <span>{shown.basis}</span>
              <span title={t('qcl.spinHint')}>{t('qcl.spinValue', { spin: shown.spin, mult: shown.spin + 1 })}</span>
              <span>{shown.unit}</span>
            </>
          )}
          {!shown && !detached && <span>隔离 CPU · 运行当前源码</span>}
          {adjusted && (
            <button className="btn btn-ghost" onClick={() => preview.setParameters({})}>
              恢复默认值
            </button>
          )}
        </div>
        <div className="panel-tools">
          {current.parameters.length > 0 && (
            <button className="btn btn-ghost" onClick={() => setShow((v) => !v)}>
              {show ? '收起参数' : '参数'}
            </button>
          )}
          <button type="button" className="btn btn-ghost" disabled={!code} onClick={() => change('')}>
            清空
          </button>
        </div>
      </footer>
      {(adjusted || detached) && (
        <div className="studio-info">
          {detached ? '右侧结构未写入代码，运行时使用左侧源码。' : '滑块仅预览当前参数，运行使用代码中的值。'}
        </div>
      )}
    </section>
  );
}
