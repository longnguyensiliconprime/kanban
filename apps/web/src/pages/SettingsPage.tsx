import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ErrorBox, Field } from '../components/ui';
import { del, patch } from '../lib/api';
import { qk } from '../lib/queries';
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
  return (
    <div className="max-w-xl space-y-8">
      <form className="card space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); rename.mutate(); }}>
        <Field label={t('workspaces.name')}>{(id) => <input id={id} className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}</Field>
        <ErrorBox error={rename.error} />
        <button className="btn-primary" disabled={!name.trim() || name === ws.name || rename.isPending}>{t('common.save')}</button>
      </form>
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
