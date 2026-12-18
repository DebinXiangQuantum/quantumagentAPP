/**
 * LoginPage.tsx —— 登录 / 注册入口。
 *
 * Props 契约：无 props；身份状态由 authStore 管理。
 * 交互：Tab 切换登录与注册；注册时邮箱账号先「发送验证码」再提交，
 *       登录只需邮箱+密码、无需验证码；提交中禁用按钮；成功后 App 自动进入主界面。
 * 失败行为：后端 401/409/422/429 的中文消息内联展示，不跳转、不丢失输入。
 */
import { useState, type FormEvent } from 'react';
import { getApi } from '../../api';
import { useTranslate } from '../../i18n';
import { useAuthStore } from '../../store/authStore';
import {
  clearRememberedCredentials,
  getRememberedCredentials,
  setRememberedCredentials,
} from '../../api/client';

type Mode = 'login' | 'register';

export function LoginPage(): JSX.Element {
  const t = useTranslate();
  const [mode, setMode] = useState<Mode>('login');
  const savedCredentials = getRememberedCredentials();
  const [email, setEmail] = useState(savedCredentials?.email ?? '');
  const [password, setPassword] = useState(savedCredentials?.password ?? '');
  const [remember, setRemember] = useState(savedCredentials !== null);
  const [displayName, setDisplayName] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [sendingCode, setSendingCode] = useState(false);
  const [codeNotice, setCodeNotice] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const busy = useAuthStore((s) => s.busy);
  const error = useAuthStore((s) => s.error);
  const login = useAuthStore((s) => s.login);
  const register = useAuthStore((s) => s.register);
  const clearError = useAuthStore((s) => s.clearError);
  const isEmail = email.includes('@');

  const switchMode = (next: Mode): void => {
    setMode(next);
    clearError();
    setVerificationCode('');
    setCodeNotice(null);
    setCodeError(null);
  };

  const sendCode = async (): Promise<void> => {
    if (!isEmail) {
      setCodeError(t('auth.codeEmailRequired'));
      return;
    }
    setSendingCode(true);
    setCodeError(null);
    setCodeNotice(null);
    try {
      const res = await getApi().authSendCode({ email: email.trim(), purpose: 'register' });
      setCodeNotice(t('auth.codeSent', { delivery: res.delivery }));
    } catch (e) {
      setCodeError(e instanceof Error ? e.message : String(e));
    } finally {
      setSendingCode(false);
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (mode === 'login') {
      const ok = await login(email, password);
      if (ok) {
        if (remember) setRememberedCredentials(email.trim(), password);
        else clearRememberedCredentials();
      }
    } else {
      await register(email, password, displayName, verificationCode);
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

        <form className="auth-form" autoComplete="on" onSubmit={(e) => void submit(e)}>
          <label className="auth-field">
            <span>{t('auth.email')}</span>
            <input
              className="input"
              type={mode === 'register' ? 'email' : 'text'}
              name="username"
              data-testid="auth-username"
              autoComplete={mode === 'login' ? 'username' : 'email'}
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
              name="password"
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={mode === 'register' ? 8 : 1}
              maxLength={128}
              required
            />
          </label>
          {mode === 'login' ? (
            <label className="auth-remember">
              <input
                type="checkbox"
                data-testid="auth-remember"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
              />
              <span>{t('auth.remember')}</span>
            </label>
          ) : null}
          {mode === 'register' ? (
            <>
              <p className="auth-hint">{t('auth.passwordHint')}</p>
              <div className="auth-code-row">
                <label className="auth-field auth-code-field">
                  <span>{t('auth.verificationCode')}</span>
                  <input
                    className="input mono"
                    data-testid="auth-verification-code"
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    placeholder={t('auth.codePlaceholder')}
                    value={verificationCode}
                    onChange={(e) => setVerificationCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    maxLength={6}
                    required={isEmail}
                  />
                </label>
                <button
                  type="button"
                  className="btn btn--sm auth-code-send"
                  data-testid="auth-send-code"
                  onClick={() => void sendCode()}
                  disabled={sendingCode || !isEmail}
                >
                  {sendingCode ? t('auth.sendingCode') : t('auth.sendCode')}
                </button>
              </div>
              <p className="auth-hint">{t('auth.codeHint')}</p>
              {codeNotice ? (
                <p className="auth-hint" data-testid="auth-code-notice">{codeNotice}</p>
              ) : null}
              {codeError ? (
                <p className="auth-error" role="alert" data-testid="auth-code-error">{codeError}</p>
              ) : null}
            </>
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
