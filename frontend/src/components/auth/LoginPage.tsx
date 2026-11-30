/**
 * LoginPage.tsx —— 登录 / 注册入口。
 *
 * Props 契约：无 props；身份状态由 authStore 管理。
 * 交互：Tab 切换登录与注册；两者均只需邮箱（或历史用户名）+ 密码，无需验证码；
 *       提交中禁用按钮；成功后 App 自动进入主界面。
 * 失败行为：后端 401/409/422 的中文消息内联展示，不跳转、不丢失输入。
 */
import { useState, type FormEvent } from 'react';
import { useTranslate } from '../../i18n';
import { useAuthStore } from '../../store/authStore';

type Mode = 'login' | 'register';

export function LoginPage(): JSX.Element {
  const t = useTranslate();
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const busy = useAuthStore((s) => s.busy);
  const error = useAuthStore((s) => s.error);
  const login = useAuthStore((s) => s.login);
  const register = useAuthStore((s) => s.register);
  const clearError = useAuthStore((s) => s.clearError);

  const switchMode = (next: Mode): void => {
    setMode(next);
    clearError();
  };

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (mode === 'login') {
      await login(email, password);
    } else {
      await register(email, password, displayName);
    }
  };

  return (
    <main className="auth-page">
      <div className="auth-glow auth-glow--cyan" aria-hidden="true" />
      <div className="auth-glow auth-glow--violet" aria-hidden="true" />
      <section className="auth-card" aria-labelledby="auth-title">
        <div className="auth-brand">
          <span className="auth-brand__mark mono">Q</span>
          <div>
            <h1 id="auth-title" className="auth-brand__title">QuantumAgent</h1>
            <p className="auth-brand__subtitle">{t('auth.subtitle')}</p>
          </div>
        </div>

        <div className="auth-tabs" role="tablist" aria-label={t('auth.tabs')}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className="auth-tab"
            data-testid="auth-tab-login"
            onClick={() => switchMode('login')}
          >
            {t('auth.login')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            className="auth-tab"
            data-testid="auth-tab-register"
            onClick={() => switchMode('register')}
          >
            {t('auth.register')}
          </button>
        </div>

        <form className="auth-form" onSubmit={(e) => void submit(e)}>
          <label className="auth-field">
            <span>{t('auth.email')}</span>
            <input
              className="input"
              type={mode === 'register' ? 'email' : 'text'}
              data-testid="auth-username"
              autoComplete="email"
              placeholder={t('auth.emailPlaceholder')}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              maxLength={254}
              required
              autoFocus
            />
          </label>
          {mode === 'register' ? (
            <label className="auth-field">
              <span>{t('auth.displayNameOptional')}</span>
              <input
                className="input"
                data-testid="auth-display-name"
                autoComplete="name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                maxLength={80}
              />
            </label>
          ) : null}
          <label className="auth-field">
            <span>{t('auth.password')}</span>
            <input
              className="input"
              data-testid="auth-password"
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={mode === 'register' ? 8 : 1}
              maxLength={128}
              required
            />
          </label>
          {mode === 'register' ? (
            <p className="auth-hint">{t('auth.passwordHint')}</p>
          ) : null}
          {error ? (
            <p className="auth-error" role="alert" data-testid="auth-error">
              {error}
            </p>
          ) : null}
          <button className="btn btn--primary auth-submit" type="submit" disabled={busy}>
            {busy
              ? t('auth.busy')
              : mode === 'login'
                ? t('auth.submitLogin')
                : t('auth.submitRegister')}
          </button>
        </form>
        <p className="auth-footnote">{t('auth.isolationNote')}</p>
      </section>
    </main>
  );
}
