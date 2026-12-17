/** 用户主动提交修改请求，带上编辑器原文和可选错误信息，绝不调用画板执行接口。 */
import { useEffect, useState } from 'react';
import { useAppStore as useChat } from '../../../../store/appStore';
import { useAppStore } from '../../store/appStore';
import { createExport } from '../files/utils';
import { errorMessage } from '../../utils/format';

interface Props {
  problem?: string;
  detached: boolean;
  close: () => void;
}

/** 与主对话使用完全相同的登录上下文、模型选择与发送行为。 */
export function AgentDialog({ problem, detached, close }: Props) {
  const [request, setRequest] = useState(problem ? '根据本次运行错误修复代码，并保留原来的计算目标。' : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const program = useAppStore((s) => s.program);
  const current = useAppStore((s) => s.current);
  const [attach, setAttach] = useState(!!current && (detached || !program.trim()));
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) close();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [close, busy]);

  const submit = async () => {
    if (!request.trim() || busy) return;
    if (useChat.getState().sending) {
      setError('当前会话正在发送，请稍后重试。');
      return;
    }
    setBusy(true);
    try {
      const lines = [
        '【分子画板 · 仅修改代码】' + request.trim(),
        '请只编写完整、独立可运行的 QCL Python 程序，通过 open_molecule_board(format="qcl") 返回。不要执行或提交计算，等我在画板点运行。',
        '使用本地 CPU，print 输出真实结果。曲线用一行 QAP_SERIES 空格加 JSON，字段 title、xLabel、yLabel、points，点包含数值 x、y 和可选 label、标准 XYZ 字符串 xyz。',
      ];
      if (program.trim()) lines.push('现有源码：\n~~~python\n' + program + '\n~~~');
      if (attach && current) {
        const m = current.molecule;
        lines.push(
          '当前画板结构，电荷 ' +
            m.totalCharge +
            '，自旋多重度 ' +
            m.multiplicity +
            '：\n' +
            createExport('xyz', current, program).content,
        );
      }
      if (problem) lines.push('本次运行日志末尾：\n' + problem.slice(-3000));
      await useChat.getState().sendMessage(lines.join('\n\n'));
      const failure = useChat.getState().sendError;
      if (failure) throw new Error(failure);
      close();
      window.location.hash = '';
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <div className="dialog-backdrop">
      <form
        className="dialog studio-agent"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        role="dialog"
        aria-modal="true"
        aria-label={program.trim() ? '让 Agent 修改' : '让 Agent 写代码'}
      >
        <h2>{program.trim() ? '让 Agent 修改' : '让 Agent 写代码'}</h2>
        <p>
          {program.trim() ? '将附上当前代码' : '请描述想做的计算'}
          {problem ? '及本次错误日志' : ''}。发送后回到对话，确认新代码后再运行。
        </p>
        <label className="field">
          修改要求
          <textarea
            className="input"
            rows={4}
            autoFocus
            required
            value={request}
            onChange={(e) => setRequest(e.target.value)}
            placeholder="例如：把扫描间隔改为 15°，输出相对能量曲线"
          />
        </label>
        {current && (
          <label className="toggle">
            <input type="checkbox" checked={attach} onChange={(e) => setAttach(e.target.checked)} />
            附上当前 3D 坐标、电荷和多重度
          </label>
        )}
        {error && (
          <div role="alert" className="hint danger">
            {error}
          </div>
        )}
        <div className="dialog-actions">
          <button className="btn" type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <button className="btn btn-primary" disabled={!request.trim() || busy}>
            {busy ? '发送中…' : '发送修改要求'}
          </button>
        </div>
      </form>
    </div>
  );
}
