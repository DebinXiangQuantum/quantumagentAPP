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
  const [showForm, setShowForm] = useState(savedCredentials === null);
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
    setShowForm(true);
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
      <section className="auth-hero" aria-hidden="true">
        <span className="auth-hero__brand">QuantumAgent</span>
        <h2 className="auth-hero__title">The platform for<br />agent engineering</h2>
        <p className="auth-hero__lead">
          Build, run, improve, and govern agents.<br />
          Own your intelligence.
        </p>
        <svg className="auth-hero__graph" viewBox="0 0 760 260" preserveAspectRatio="none">
          <path d="M0 40 C 180 40, 250 170, 420 170 S 640 170, 760 170" />
          <path d="M0 90 C 170 90, 260 190, 430 190 S 650 190, 760 190" />
          <path d="M0 140 C 160 140, 270 210, 440 210 S 660 210, 760 210" />
          <path d="M0 190 C 150 190, 280 230, 450 230 S 670 230, 760 230" />
          {[40, 90, 140, 190, 240].map((x) => <circle key={`l-${x}`} cx={x} cy={x * 0.55 + 20} r="5" />)}
          {[420, 500, 580, 660, 740].map((x) => <circle key={`r-${x}`} cx={x} cy={170} r="5" />)}
        </svg>
        <div className="auth-hero__trusted">
          <span>Trusted by</span>
          <div className="auth-hero__logos">
            <span>RIPPLING</span><span>clay</span><span>Harvey</span><span>vanta</span>
            <span>NVIDIA</span><span>coinbase</span><span>workday</span><span>BRIDGEWATER</span>
          </div>
        </div>
      </section>

      <section className="auth-card" aria-labelledby="auth-title">
        <h1 id="auth-title" className="auth-card__title">
          {mode === 'login' ? t('auth.welcome') : t('auth.createAccount')}
        </h1>

        {mode === 'login' && savedCredentials && !showForm ? (
          <>
            <p className="auth-card__label">{t('auth.lastUsed')}</p>
            <button
              type="button"
              className="auth-last-used"
              data-testid="auth-last-used"
              disabled={busy}
              onClick={() => void login(savedCredentials.email, savedCredentials.password)}
            >
              <span className="auth-last-used__avatar">{(savedCredentials.email[0] ?? 'U').toUpperCase()}</span>
              <span className="auth-last-used__info">
                <span className="auth-last-used__name truncate">{savedCredentials.email}</span>
                <span className="auth-last-used__sub">QuantumAgent</span>
              </span>
              <span className="auth-last-used__arrow" aria-hidden="true">→</span>
            </button>
            <button
              type="button"
              className="auth-alt"
              data-testid="auth-use-another"
              onClick={() => setShowForm(true)}
            >
              {t('auth.useAnother')}
            </button>
            <p className="auth-switch">
              {t('auth.noAccount')}{' '}
              <button type="button" className="auth-link" data-testid="auth-tab-register" onClick={() => switchMode('register')}>
                {t('auth.register')}
              </button>
            </p>
          </>
        ) : (
          <>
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
            <p className="auth-switch">
              {mode === 'login' ? t('auth.noAccount') : t('auth.hasAccount')}{' '}
              <button
                type="button"
                className="auth-link"
                data-testid={mode === 'login' ? 'auth-tab-register' : 'auth-tab-login'}
                onClick={() => switchMode(mode === 'login' ? 'register' : 'login')}
              >
                {mode === 'login' ? t('auth.register') : t('auth.login')}
              </button>
            </p>
          </>
        )}
      </section>
    </main>
  );
}
