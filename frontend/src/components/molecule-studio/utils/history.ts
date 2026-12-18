/** 只关联本条消息内显式配对的 QCL 结果。旧卡片缺标识时保留源码，避免误配。 */
import type { Artifact } from '../../../types/domain';
import type { StudioRun } from '../../../api/client';

/** 同一次执行的代码与原始输出共享 run_id，聊天摘要不作数据源。 */
export function linkResult(code: Artifact, siblings: readonly Artifact[]): Artifact {
  if (code?.type !== 'code') return code;
  const p = code.payload as Record<string, unknown> | null;
  if (!p || p.language !== 'qcl' || !p.run_id || typeof p.run_id !== 'string') return code;
  for (const item of siblings) {
    if (item?.type !== 'result') continue;
    const r = item.payload as (Partial<StudioRun> & { kind?: string; timed_out?: boolean }) | null;
    if (r?.kind !== 'qcl' || r.run_id !== p.run_id || typeof r.stdout !== 'string') continue;
    const history: StudioRun = {
      run_id: p.run_id,
      stdout: r.stdout,
      stderr: typeof r.stderr === 'string' ? r.stderr : '',
      status: r.timed_out ? 'timeout' : r.status === 'ok' ? 'ok' : 'failed',
      elapsed_s: r.elapsed_s,
    };
    return { ...code, payload: { ...p, history } };
  }
  return code;
}
