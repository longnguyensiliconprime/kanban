import { useTranslation } from 'react-i18next';
import { Link, Outlet, useNavigate } from 'react-router';
import { useAuth } from '../lib/auth';
import { Avatar, LangSwitch } from './ui';

export function AppLayout() {
  const { t } = useTranslation();
  const { user, signOut } = useAuth();
  const nav = useNavigate();
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/90 backdrop-blur">
        <div className="flex h-12 items-center gap-3 px-3 sm:px-5">
          <Link to="/" className="flex items-center gap-2 font-semibold text-indigo-700">
            <img src="/favicon.svg" alt="" className="h-6 w-6" /> <span className="hidden sm:inline">{t('app.name')}</span>
          </Link>
          <Link to="/" className="btn-ghost text-sm">{t('nav.workspaces')}</Link>
          <div className="ml-auto flex items-center gap-2">
            <LangSwitch />
            <Link to="/account" className="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-slate-100" title={t('nav.account')}>
              <Avatar name={user!.name} size="sm" />
              <span className="hidden max-w-32 truncate text-sm md:inline">{user!.name}</span>
            </Link>
            <button className="btn-ghost text-sm" onClick={async () => { await signOut(); nav('/login'); }}>{t('auth.logout')}</button>
          </div>
        </div>
      </header>
      <main className="flex min-h-0 flex-1 flex-col">
        <Outlet />
      </main>
    </div>
  );
}
