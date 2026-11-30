/**
 * GpuCredentialDialog.tsx —— GPU 计算节点按需凭据弹窗。
 *
 * 触发条件：调度器实际选择 GPU worker 执行代码且任务尚无凭据时，经全局
 * SSE 发出 gpu.credential_required。组件只把账号/密码提交给当前任务；后端
 * 按登录用户与节点在本进程内复用，登出时清除。前端不写 localStorage，
 * 凭据也不进入消息或任务展示。
 *
 * Props 契约：无 props，状态来自 appStore。失败内联展示，输入不清空以便
 * 用户修正后重试。
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslate } from '../../i18n';
import { useAppStore } from '../../store/appStore';

export function GpuCredentialDialog(): JSX.Element | null {
  const t = useTranslate();
  const request = useAppStore((s) => s.gpuCredentialRequest);
  const submitting = useAppStore((s) => s.gpuCredentialSubmitting);
  const error = useAppStore((s) => s.gpuCredentialError);
  const submitGpuCredential = useAppStore((s) => s.submitGpuCredential);
  const [username, setUsername] = useState('');
  const [credential, setCredential] = useState('');
  const userRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (request === null) {
      setCredential('');
      setUsername('');
      return;
    }
    userRef.current?.focus();
  }, [request]);

  if (request === null) return null;

  return (
    <div className="gpu-credential-root" role="presentation">
      <div className="gpu-credential-backdrop" aria-hidden="true" />
      <form
        className="gpu-credential card--elevated"
        data-testid="gpu-credential-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="gpu-credential-title"
        onSubmit={(event) => {
          event.preventDefault();
          if (!submitting && username.trim() && credential.trim()) {
            void submitGpuCredential(username, credential);
          }
        }}
      >
        <h2 id="gpu-credential-title" className="gpu-credential__title">
          {t('gpuCredential.title')}
        </h2>
        <p className="gpu-credential__node mono">
          {t('gpuCredential.node', { node: request.node_name || request.node_id })}
        </p>
        <p className="settings-hint">{t('gpuCredential.reason', { reason: request.reason })}</p>
        <label className="settings-field__label" htmlFor="gpu-credential-user">
          {t('gpuCredential.username')}
        </label>
        <input
          ref={userRef}
          id="gpu-credential-user"
          className="input mono"
          data-testid="gpu-credential-user"
          autoComplete="username"
          placeholder={t('gpuCredential.usernamePlaceholder')}
          value={username}
          onChange={(event) => setUsername(event.target.value)}
        />
        <label className="settings-field__label" htmlFor="gpu-credential-input">
          {t('gpuCredential.label')}
        </label>
        <input
          id="gpu-credential-input"
          className="input mono"
          data-testid="gpu-credential-input"
          type="password"
          autoComplete="off"
          placeholder={t('gpuCredential.placeholder')}
          value={credential}
          onChange={(event) => setCredential(event.target.value)}
        />
        <p className="settings-hint">{t('gpuCredential.hint')}</p>
        {error ? (
          <div className="settings-inline-error" role="alert">
            {error}
          </div>
        ) : null}
        <div className="gpu-credential__actions">
          <button
            type="submit"
            className="btn btn--primary"
            data-testid="gpu-credential-submit"
          disabled={submitting || username.trim().length === 0 || credential.trim().length === 0}
          >
            {submitting ? t('gpuCredential.submitting') : t('gpuCredential.submit')}
          </button>
        </div>
      </form>
    </div>
  );
}
