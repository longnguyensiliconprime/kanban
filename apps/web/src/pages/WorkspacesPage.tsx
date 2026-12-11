import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { EmptyState, ErrorBox, PageLoader, RoleBadge } from '../components/ui';
import { post } from '../lib/api';
import { qk, useWorkspaces } from '../lib/queries';
import type { Workspace } from '../lib/types';

export function WorkspacesPage() {
  const { t } = useTranslation();
  const q = useWorkspaces();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () => post<Workspace>('/workspaces', { name }),
    onSuccess: (ws) => { qc.invalidateQueries({ queryKey: qk.workspaces }); nav(`/w/${ws.id}`); },
  });
  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-8">
      <h1 className="mb-6 text-xl font-semibold">{t('workspaces.title')}</h1>
      <form className="mb-6 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}>
        <input className="input max-w-xs" placeholder={t('workspaces.name')} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        <button className="btn-primary" disabled={!name.trim() || create.isPending}>{t('workspaces.create')}</button>
      </form>
      <ErrorBox error={create.error ?? q.error} />
      {q.isLoading ? <PageLoader /> : !q.data?.length ? <EmptyState>{t('workspaces.empty')}</EmptyState> : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {q.data.map((w) => (
            <li key={w.id}>
              <Link to={`/w/${w.id}`} className="card block p-4 transition hover:border-indigo-300 hover:shadow">
                <div className="flex items-start justify-between gap-2">
                  <span className="truncate font-medium">{w.name}</span>
                  <RoleBadge role={w.role} />
                </div>
                <p className="mt-2 text-xs text-slate-500">{t('workspaces.members', { count: w.memberCount })}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
