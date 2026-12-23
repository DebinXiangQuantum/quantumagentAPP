/** 画板一次提交一个可追踪的 CPU 任务，源码快照一直与结果一起保存。 */
import { useEffect, useState } from 'react';
import { getApi } from '../../../api';
import { ApiError } from '../../../api/client';
import { errorMessage } from '../utils/format';
import { useAppStore, type RunSnapshot } from './appStore';

const INTERVAL_MS = 750;
const STATUS_RETRY_MS = 3000;

/** 只有仍然属于同一次运行的异步结果可以回写，退出登录和更新的运行都优先。 */
function update(previous: RunSnapshot, next: RunSnapshot) {
  if (useAppStore.getState().run === previous) useAppStore.setState({ run: next });
}

/** 只在画板可见时查状态。返回会话后再进画板，恢复跟踪同一任务。 */
export function useStudioRun() {
  const run = useAppStore((s) => s.run);
  const [issue, setIssue] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const running = run?.result.status === 'running';
  const id = run?.result.run_id;

  useEffect(() => {
    if (!running || !run || !id || cancelling) return;
    let closed = false;
    let timer: number;
    const poll = async () => {
      let delay = INTERVAL_MS;
      try {
        const result = await getApi().getStudioRun(id);
        if (closed) return;
        if (result.run_id !== id) throw new Error('运行编号不一致。');
        setIssue('');
        if (result.status !== 'running') {
          update(run, { code: run.code, result });
          return;
        }
      } catch (err) {
        if (closed) return;
        if (err instanceof ApiError && [401, 403, 404].includes(err.status)) {
          update(run, {
            code: run.code,
            result: { ...run.result, status: 'failed', stderr: '任务已过期或当前会话无权查看。' },
          });
          return;
        }
        setIssue('暂时无法查询任务，正在重试。' + errorMessage(err));
        delay = STATUS_RETRY_MS;
      }
      timer = window.setTimeout(() => void poll(), delay);
    };
    timer = window.setTimeout(() => void poll(), INTERVAL_MS);
    return () => {
      closed = true;
      window.clearTimeout(timer);
    };
  }, [run, id, running, cancelling]);

  const start = async () => {
    const { program: code, run: previous } = useAppStore.getState();
    if (!code.trim() || previous?.result.status === 'running') return;
    setIssue('');
    const submitted: RunSnapshot = { code, result: { run_id: '', status: 'running', stdout: '', stderr: '' } };
    useAppStore.setState({ run: submitted });
    try {
      const result = await getApi().startStudioRun(code);
      if (!result.run_id) throw new Error('服务器没有返回任务编号。');
      update(submitted, { code, result });
    } catch (err) {
      // 提交被限流或网络失败时不能覆盖上一次成功结果，否则会丢失已算出的图表和日志。
      if (useAppStore.getState().run === submitted) useAppStore.setState({ run: previous });
      setIssue(
        previous
          ? `提交未完成：${errorMessage(err)} 已保留上一次计算结果。`
          : `提交未完成：${errorMessage(err)}`,
      );
    }
  };
  const cancel = async () => {
    if (!run || !id || !running || cancelling) return;
    setCancelling(true);
    try {
      const result = await getApi().cancelStudioRun(id);
      if (result.run_id !== id) throw new Error('取消响应的任务编号不一致。');
      update(run, { code: run.code, result });
      setIssue('');
    } catch (err) {
      setIssue('取消尚未确认。' + errorMessage(err));
    } finally {
      setCancelling(false);
    }
  };
  return { run, running, issue, cancelling, start, cancel };
}
