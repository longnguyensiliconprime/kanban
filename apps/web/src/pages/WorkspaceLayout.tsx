import { useTranslation } from 'react-i18next';
import { NavLink, Outlet, useOutletContext, useParams } from 'react-router';
import { ErrorBox, PageLoader, RoleBadge } from '../components/ui';
import { useWorkspace } from '../lib/queries';
import type { Workspace } from '../lib/types';

export const useWs = () => useOutletContext<Workspace>();

export function WorkspaceLayout() {
  const { wsId = '' } = useParams();
  const { t } = useTranslation();
  const q = useWorkspace(wsId);
  if (q.isLoading) return <PageLoader />;
  if (!q.data) return <div className="mx-auto max-w-4xl p-4"><ErrorBox error={q.error} /></div>;
  const ws = q.data;
  const isAdmin = ws.role === 'OWNER' || ws.role === 'ADMIN';
  const tabs = [
    { to: '', label: t('nav.boards'), end: true },
    { to: 'members', label: t('nav.members') },
    ...(isAdmin ? [{ to: 'audit', label: t('nav.audit') }, { to: 'webhooks', label: t('nav.webhooks') }] : []),
    { to: 'settings', label: t('nav.settings') },
  ];
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="truncate text-xl font-semibold">{ws.name}</h1>
        <RoleBadge role={ws.role} />
      </div>
      <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-slate-200">
        {tabs.map((tab) => (
          <NavLink key={tab.to} to={tab.to} end={tab.end}
            className={({ isActive }) => `-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${isActive ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>
            {tab.label}
          </NavLink>
        ))}
      </nav>
      <Outlet context={ws} />
    </div>
  );
}
