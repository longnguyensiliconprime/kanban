import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ErrorBox, Field } from '../components/ui';
import { fmtBytes } from '../i18n';
import { del, get, patch } from '../lib/api';
import { qk } from '../lib/queries';
import type { StorageUsage } from '../lib/types';
import { useWs } from './WorkspaceLayout';

export function SettingsPage() {
  const ws = useWs();
  const { t } = useTranslation();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [name, setName] = useState(ws.name);
  const [confirmName, setConfirmName] = useState('');
  const rename = useMutation({
    mutationFn: () => patch(`/workspaces/${ws.id}`, { name }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.workspace(ws.id) }); qc.invalidateQueries({ queryKey: qk.workspaces }); },
  });
  const remove = useMutation({
    mutationFn: () => del(`/workspaces/${ws.id}`, { confirmName }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.workspaces }); nav('/'); },
  });
  const isAdmin = ws.role === 'OWNER' || ws.role === 'ADMIN';
  return (
    <div className="max-w-xl space-y-8">
      <Storage wsId={ws.id} />
      {isAdmin && <form className="card space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); rename.mutate(); }}>
        <Field label={t('workspaces.name')}>{(id) => <input id={id} className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}</Field>
        <ErrorBox error={rename.error} />
        <button className="btn-primary" disabled={!name.trim() || name === ws.name || rename.isPending}>{t('common.save')}</button>
      </form>}
      {ws.role === 'OWNER' && (
        <div className="rounded-lg border border-red-200 bg-red-50/50 p-4">
          <h3 className="font-semibold text-red-700">{t('settings.danger')}</h3>
          <p className="mt-1 text-sm text-slate-600">{t('settings.deleteHint')}</p>
          <input className="input mt-3" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} placeholder={ws.name} aria-label={t('settings.deleteWorkspace')} />
          <ErrorBox error={remove.error} />
          <button className="btn-danger mt-3" disabled={confirmName !== ws.name || remove.isPending} onClick={() => remove.mutate()}>{t('settings.deleteWorkspace')}</button>
        </div>
      )}
    </div>
  );
}

function Storage({ wsId }: { wsId: string }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: qk.storage(wsId), queryFn: () => get<StorageUsage>(`/workspaces/${wsId}/storage`) });
  if (!q.data) return null;
  const pct = Math.min(100, Math.round((q.data.usedBytes / q.data.quotaBytes) * 100));
  return (
    <section className="card space-y-2 p-4">
      <h3 className="font-semibold">{t('attachments.storage')}</h3>
      <div className="h-2 overflow-hidden rounded bg-slate-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className={`h-full ${pct > 90 ? 'bg-red-500' : 'bg-indigo-500'}`} style={{ width: `${pct}%` }} />
      </div>
      <p className="text-sm text-slate-600">{t('attachments.used', { used: fmtBytes(q.data.usedBytes), quota: fmtBytes(q.data.quotaBytes) })}</p>
      <p className="text-xs text-slate-500">{t('attachments.limits', { size: fmtBytes(q.data.maxFileBytes), types: q.data.allowedExtensions.join(', ') })}</p>
    </section>
  );
}
