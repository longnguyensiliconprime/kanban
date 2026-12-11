import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AuditList } from '../components/AuditList';
import { EmptyState, ErrorBox, PageLoader } from '../components/ui';
import { get } from '../lib/api';
import { qk, useMembers } from '../lib/queries';
import type { AuditEntry, Page } from '../lib/types';
import { useWs } from './WorkspaceLayout';

const ACTION_GROUPS = ['workspace.', 'member.', 'invite.', 'board.', 'column.', 'card.', 'comment.'];

interface Filters { category: string; action: string; actorId: string; from: string; to: string }
const EMPTY: Filters = { category: '', action: '', actorId: '', from: '', to: '' };

export function AuditPage() {
  const ws = useWs();
  const { t } = useTranslation();
  const members = useMembers(ws.id);
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const set = (k: keyof Filters) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setFilters((f) => ({ ...f, [k]: e.target.value }));

  const q = useInfiniteQuery({
    queryKey: qk.audit(ws.id, filters),
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ limit: '50' });
      if (filters.category) p.set('category', filters.category);
      if (filters.action) p.set('action', filters.action);
      if (filters.actorId) p.set('actorId', filters.actorId);
      if (filters.from) p.set('from', new Date(`${filters.from}T00:00:00`).toISOString());
      if (filters.to) p.set('to', new Date(`${filters.to}T23:59:59.999`).toISOString());
      if (pageParam) p.set('cursor', pageParam);
      return get<Page<AuditEntry>>(`/workspaces/${ws.id}/audit-logs?${p}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const allActions = Object.keys(t('actions', { returnObjects: true }) as Record<string, string>).filter((a) => !a.startsWith('auth.'));

  return (
    <div>
      <div className="card mb-4 grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-5">
        <label className="text-xs">{t('audit.category')}
          <select className="input mt-1" value={filters.category} onChange={set('category')}>
            <option value="">{t('common.all')}</option>
            <option value="DATA">{t('audit.DATA')}</option>
            <option value="SECURITY">{t('audit.SECURITY')}</option>
          </select>
        </label>
        <label className="text-xs">{t('audit.actionFilter')}
          <select className="input mt-1" value={filters.action} onChange={set('action')}>
            <option value="">{t('common.all')}</option>
            {ACTION_GROUPS.map((g) => (
              <optgroup key={g} label={g.replace('.', '')}>
                <option value={g}>{g}*</option>
                {allActions.filter((a) => a.startsWith(g)).map((a) => <option key={a} value={a}>{t(`actions.${a}`)}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="text-xs">{t('audit.actor')}
          <select className="input mt-1" value={filters.actorId} onChange={set('actorId')}>
            <option value="">{t('common.all')}</option>
            {members.data?.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.email})</option>)}
          </select>
        </label>
        <label className="text-xs">{t('audit.from')}<input type="date" className="input mt-1" value={filters.from} onChange={set('from')} /></label>
        <label className="text-xs">{t('audit.to')}<input type="date" className="input mt-1" value={filters.to} onChange={set('to')} /></label>
        {JSON.stringify(filters) !== JSON.stringify(EMPTY) && (
          <button className="btn-ghost text-xs sm:col-span-2 lg:col-span-5 lg:justify-self-end" onClick={() => setFilters(EMPTY)}>{t('common.reset')}</button>
        )}
      </div>
      <ErrorBox error={q.error} />
      {q.isLoading ? <PageLoader /> : !items.length ? <EmptyState>{t('audit.empty')}</EmptyState> : <AuditList items={items} users={Object.fromEntries((members.data ?? []).map((m) => [m.id, m.name]))} />}
      {q.hasNextPage && (
        <div className="mt-4 text-center">
          <button className="btn-secondary" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>{t('common.more')}</button>
        </div>
      )}
    </div>
  );
}
