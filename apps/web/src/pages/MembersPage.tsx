import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Avatar, ErrorBox, Field, PageLoader, RoleBadge, useConfirm } from '../components/ui';
import { fmtDate } from '../i18n';
import { del, get, patch, post } from '../lib/api';
import { useAuth } from '../lib/auth';
import { qk, useMembers } from '../lib/queries';
import type { Invite, Member, Role } from '../lib/types';
import { useWs } from './WorkspaceLayout';

/** Phản chiếu Policy phía server để ẩn các thao tác không được phép (server vẫn là nơi kiểm tra cuối cùng). */
const grantable = (actor: Role): Role[] => (actor === 'OWNER' ? ['ADMIN', 'MEMBER', 'VIEWER'] : actor === 'ADMIN' ? ['MEMBER', 'VIEWER'] : []);
const canManage = (actor: Role, target: Role) => target !== 'OWNER' && (actor === 'OWNER' || (actor === 'ADMIN' && (target === 'MEMBER' || target === 'VIEWER')));

export function MembersPage() {
  const ws = useWs();
  const { t } = useTranslation();
  const { user } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useMembers(ws.id);
  const { confirm, dialog } = useConfirm();
  const refresh = () => { qc.invalidateQueries({ queryKey: ['workspace', ws.id] }); qc.invalidateQueries({ queryKey: qk.workspaces }); };

  const changeRole = useMutation({ mutationFn: ({ id, role }: { id: string; role: Role }) => patch(`/workspaces/${ws.id}/members/${id}`, { role }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (id: string) => del(`/workspaces/${ws.id}/members/${id}`), onSuccess: refresh });
  const transfer = useMutation({ mutationFn: (id: string) => post(`/workspaces/${ws.id}/transfer-ownership`, { userId: id }), onSuccess: refresh });
  const leave = useMutation({
    mutationFn: () => post(`/workspaces/${ws.id}/leave`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.workspaces }); nav('/'); },
  });
  const err = changeRole.error ?? remove.error ?? transfer.error ?? leave.error;

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_380px]">
      <section>
        <h2 className="mb-3 font-semibold">{t('members.title')} {q.data && <span className="text-slate-400">({q.data.length})</span>}</h2>
        <ErrorBox error={err} />
        {q.isLoading ? <PageLoader /> : (
          <ul className="card divide-y divide-slate-100">
            {q.data?.map((m) => (
              <MemberRow key={m.id} m={m} isMe={m.id === user?.id} actor={ws.role}
                onRole={(role) => changeRole.mutate({ id: m.id, role })}
                onRemove={async () => { if (await confirm(t('members.removeConfirm', { name: m.name }))) remove.mutate(m.id); }}
                onTransfer={async () => { if (await confirm(t('members.transferConfirm', { name: m.name }))) transfer.mutate(m.id); }}
              />
            ))}
          </ul>
        )}
        <div className="mt-4">
          {ws.role === 'OWNER'
            ? <p className="text-xs text-slate-500">{t('members.ownerCannotLeave')}</p>
            : <button className="btn-ghost text-sm text-red-600" onClick={async () => { if (await confirm(t('members.leaveConfirm'))) leave.mutate(); }}>{t('members.leave')}</button>}
        </div>
      </section>
      {(ws.role === 'OWNER' || ws.role === 'ADMIN') && <InvitesPanel wsId={ws.id} actor={ws.role} />}
      {dialog}
    </div>
  );
}

function MemberRow({ m, isMe, actor, onRole, onRemove, onTransfer }: {
  m: Member; isMe: boolean; actor: Role; onRole: (r: Role) => void; onRemove: () => void; onTransfer: () => void;
}) {
  const { t } = useTranslation();
  const manageable = !isMe && canManage(actor, m.role);
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3" data-testid={`member-${m.email}`}>
      <Avatar name={m.name} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{m.name} {isMe && <span className="text-slate-400">({t('common.you')})</span>}</div>
        <div className="truncate text-xs text-slate-500">{m.email}</div>
      </div>
      {manageable ? (
        <select className="input w-auto py-1 text-xs" value={m.role} aria-label={t('members.role')} onChange={(e) => onRole(e.target.value as Role)}>
          {[...new Set([m.role, ...grantable(actor)])].map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
        </select>
      ) : <RoleBadge role={m.role} />}
      {(manageable || (actor === 'OWNER' && !isMe)) && (
        <div className="flex gap-1">
          {actor === 'OWNER' && !isMe && <button className="btn-ghost px-2 text-xs" onClick={onTransfer}>{t('members.transfer')}</button>}
          {manageable && <button className="btn-ghost px-2 text-xs text-red-600" onClick={onRemove} aria-label={t('members.remove')}>{t('common.delete')}</button>}
        </div>
      )}
    </li>
  );
}

function InvitesPanel({ wsId, actor }: { wsId: string; actor: Role }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [role, setRole] = useState<Role>('MEMBER');
  const [days, setDays] = useState(7);
  const [maxUses, setMaxUses] = useState('');
  const [created, setCreated] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const q = useQuery({ queryKey: qk.invites(wsId), queryFn: () => get<Invite[]>(`/workspaces/${wsId}/invites`) });
  const create = useMutation({
    mutationFn: () => post<Invite>(`/workspaces/${wsId}/invites`, { role, expiresInDays: days, ...(maxUses && { maxUses: Number(maxUses) }) }),
    onSuccess: (inv) => { setCreated(`${location.origin}/invite/${inv.token}`); setCopied(false); qc.invalidateQueries({ queryKey: qk.invites(wsId) }); },
  });
  const revoke = useMutation({ mutationFn: (id: string) => del(`/workspaces/${wsId}/invites/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: qk.invites(wsId) }) });

  return (
    <section>
      <h2 className="mb-3 font-semibold">{t('invites.title')}</h2>
      <div className="card space-y-3 p-4">
        <Field label={t('invites.role')} hint={t(`roleDesc.${role}`)}>{(id) => (
          <select id={id} className="input" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {grantable(actor).map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
          </select>
        )}</Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('invites.expires')}>{(id) => <input id={id} type="number" min={1} max={30} className="input" value={days} onChange={(e) => setDays(Math.min(30, Math.max(1, Number(e.target.value) || 1)))} />}</Field>
          <Field label={t('invites.maxUses')}>{(id) => <input id={id} type="number" min={1} className="input" placeholder={t('invites.unlimited')} value={maxUses} onChange={(e) => setMaxUses(e.target.value)} />}</Field>
        </div>
        <ErrorBox error={create.error ?? revoke.error} />
        <button className="btn-primary w-full" onClick={() => create.mutate()} disabled={create.isPending}>{t('invites.create')}</button>
        {created && (
          <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
            <p className="mb-2">{t('invites.created')}</p>
            <div className="flex gap-2">
              <input readOnly className="input text-xs" value={created} data-testid="invite-link" onFocus={(e) => e.target.select()} />
              <button className="btn-secondary text-xs" onClick={() => navigator.clipboard.writeText(created).then(() => setCopied(true))}>{copied ? t('common.copied') : t('common.copy')}</button>
            </div>
          </div>
        )}
      </div>
      <ul className="mt-4 space-y-2">
        {q.data?.length === 0 && <li className="text-sm text-slate-500">{t('invites.none')}</li>}
        {q.data?.map((inv) => (
          <li key={inv.id} className="flex items-center gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs">
            <RoleBadge role={inv.role} />
            <span className="text-slate-500">{t('invites.uses', { uses: inv.uses, max: inv.maxUses ?? '∞' })} · {t('invites.expiresAt', { date: fmtDate(inv.expiresAt) })}</span>
            {grantable(actor).includes(inv.role) && <button className="btn-ghost ml-auto px-2 text-xs text-red-600" onClick={() => revoke.mutate(inv.id)}>{t('invites.revoke')}</button>}
          </li>
        ))}
      </ul>
    </section>
  );
}
