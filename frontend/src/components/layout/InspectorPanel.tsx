/**
 * InspectorPanel.tsx —— 检查器「硬件拓扑 / 任务 DAG」内容（design.md §5/§6，v1.1 i18n）。
 *
 * 职责：
 *  - 导出 `InspectorBody`（按 tab 渲染内容）供左侧导航进入的 `InspectorPage` 复用；
 *  - 兼容保留 `InspectorPanel`（360px 侧栏形态，tablist + 内容）。
 *  - 硬件拓扑：HardwareTopology（store.hardwareNodes + 任务回溯 + 利用率历史）；
 *  - 任务 DAG：当前会话的任务列表（无则全量），逐个 DagView 渲染。
 * Props 契约：InspectorBody 接收 tab；InspectorPanel 无 props（Tab 状态来自 uiStore）。
 */
import { useUiStore, type InspectorTab } from '../../store/uiStore';
import { useAppStore } from '../../store/appStore';
import { getApi } from '../../api';
import { useState } from 'react';
import { HardwareTopology } from '../viz/HardwareTopology';
import { DagView } from '../viz/DagView';
import { DagSkeleton, HwGridSkeleton } from '../common/Skeletons';
import { useTranslate } from '../../i18n';
import type { Task } from '../../types/domain';

export const INSPECTOR_TABS: ReadonlyArray<{ id: InspectorTab; key: string }> = [
  { id: 'hardware', key: 'inspector.tab.hardware' },
  { id: 'dag', key: 'inspector.tab.dag' },
];

/** 按 tab 渲染「硬件拓扑 / 任务 DAG」主体（不含外层容器与 tablist）。 */
export function InspectorBody(props: { tab: InspectorTab }): JSX.Element {
  const t = useTranslate();
  const tab = props.tab;

  const hardwareNodes = useAppStore((s) => s.hardwareNodes);
  const tasks = useAppStore((s) => s.tasks);
  const history = useAppStore((s) => s.utilHistoryByNode);
  const activeCid = useAppStore((s) => s.activeConversationId);
  const booted = useAppStore((s) => s.booted);
  const bootError = useAppStore((s) => s.bootError);
  const clearTaskHistory = useAppStore((s) => s.clearTaskHistory);
  const deleteTask = useAppStore((s) => s.deleteTask);
  const cancelTask = useAppStore((s) => s.cancelTask);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const [cancellingTaskId, setCancellingTaskId] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);

  // 当前会话的任务优先；无则展示全部（跨会话可观察）
  const scopedTasks = activeCid
    ? tasks.filter((tk) => tk.conversation_id === activeCid)
    : [];
  const visibleTasks = scopedTasks.length > 0 ? scopedTasks : tasks;
  const hasFinishedTasks = tasks.some(
    (task) => !['pending', 'running'].includes(task.status),
  );

  // §6.3 v1.3：嵌套下钻——按 subtask_id 拉取子任务（404/畸形 → null 降级）
  const loadTaskForDag = async (taskId: string): Promise<Task | null> => {
    try {
      return await getApi().getTask(taskId);
    } catch {
      return null;
    }
  };

  const clearHistory = async (): Promise<void> => {
    setClearing(true);
    setClearError(null);
    try {
      await clearTaskHistory();
    } catch (error) {
      setClearError(error instanceof Error ? error.message : String(error));
    } finally {
      setClearing(false);
    }
  };

  const stopTask = async (taskId: string): Promise<void> => {
    setCancellingTaskId(taskId);
    setCancelError(null);
    try {
      await cancelTask(taskId);
    } catch (error) {
      setCancelError(error instanceof Error ? error.message : String(error));
    } finally {
      setCancellingTaskId(null);
    }
  };

  return (
    <>
      {!booted && !bootError ? (
        // loading：同构骨架（硬件卡片 / DAG 节点）
        tab === 'hardware' ? (
          <HwGridSkeleton count={4} />
        ) : (
          <DagSkeleton />
        )
      ) : tab === 'hardware' ? (
        <HardwareTopology
          nodes={hardwareNodes}
          tasks={tasks}
          history={history}
          onDeleteTask={deleteTask}
        />
      ) : (
        <div className="inspector-panel__dags">
          {hasFinishedTasks ? (
            <div className="inspector-panel__actions">
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                data-testid="clear-task-history"
                disabled={clearing}
                onClick={() => void clearHistory()}
              >
                {clearing
                  ? t('inspector.clearing')
                  : t('inspector.clearHistory')}
              </button>
              {clearError ? (
                <span className="inspector-panel__error" role="alert">
                  {t('inspector.clearError', { message: clearError })}
                </span>
              ) : null}
            </div>
          ) : null}
          {visibleTasks.length === 0 ? (
            <DagView task={null} />
          ) : (
            <>
              {cancelError ? (
                <p className="inspector-panel__error" role="alert">
                  {t('dag.cancel.error', { message: cancelError })}
                </p>
              ) : null}
              {visibleTasks.map((task) => (
                <DagView
                  key={task.id}
                  task={task}
                  loadTask={loadTaskForDag}
                  onCancel={(taskId) => void stopTask(taskId)}
                  cancelling={cancellingTaskId === task.id}
                />
              ))}
            </>
          )}
        </div>
      )}
    </>
  );
}

export function InspectorPanel(): JSX.Element {
  const t = useTranslate();
  const open = useUiStore((s) => s.inspectorOpen);
  const activeTab = useUiStore((s) => s.inspectorTab);
  const selectTab = useUiStore((s) => s.selectInspectorTab);

  return (
    <aside
      className="inspector-panel"
      data-testid="inspector-panel"
      data-collapsed={String(!open)}
      aria-label={t('inspector.aria')}
    >
      <div className="inspector-panel__tabs" role="tablist" aria-label={t('inspector.tabs')}>
        {INSPECTOR_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            className="tab"
            aria-selected={activeTab === tab.id}
            onClick={() => selectTab(tab.id)}
          >
            {t(tab.key)}
          </button>
        ))}
      </div>
      <div className="inspector-panel__body">
        <InspectorBody tab={activeTab} />
      </div>
    </aside>
  );
}
