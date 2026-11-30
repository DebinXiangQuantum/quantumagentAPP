/**
 * App.tsx —— 根组件。
 *
 * 职责：挂载时触发一次数据 bootstrap（REST + SSE 订阅），渲染应用外壳。
 * 失败行为：bootstrap 失败由各面板的空态/错误态呈现（store.bootError）。
 */
import { useEffect } from 'react';
import { AppShell } from './components/layout/AppShell';
import { LoginPage } from './components/auth/LoginPage';
import { useAppStore } from './store/appStore';
import { useAuthStore } from './store/authStore';
import { useTranslate } from './i18n';

export function App(): JSX.Element {
  const t = useTranslate();
  const authStatus = useAuthStore((s) => s.status);
  const restore = useAuthStore((s) => s.restore);

  useEffect(() => {
    void restore();
  }, [restore]);

  useEffect(() => {
    if (authStatus === 'authenticated') void useAppStore.getState().bootstrap();
  }, [authStatus]);

  if (authStatus === 'checking') {
    return (
      <main className="auth-page">
        <div className="auth-loading mono" role="status">{t('auth.checking')}</div>
      </main>
    );
  }
  if (authStatus === 'anonymous') return <LoginPage />;
  return <AppShell />;
}
