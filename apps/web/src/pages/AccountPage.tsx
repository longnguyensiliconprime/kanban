import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { AuditList } from '../components/AuditList';
import { ErrorBox, Field, PageLoader } from '../components/ui';
import { fmtDateTime } from '../i18n';
import { del, get, patch, post } from '../lib/api';
import { useAuth } from '../lib/auth';
import { qk } from '../lib/queries';
import type { AuditEntry, Page, Session, User } from '../lib/types';

export function AccountPage() {
  const { t } = useTranslation();
  return (
    <div className="mx-auto w-full max-w-3xl space-y-8 px-4 py-8">
      <h1 className="text-xl font-semibold">{t('account.title')}</h1>
      <Profile />
      <ChangePassword />
      <Sessions />
      <SecurityEvents />
    </div>
  );
}

function Profile() {
  const { t, i18n } = useTranslation();
  const { user, setUser } = useAuth();
  const [name, setName] = useState(user!.name);
  const m = useMutation({ mutationFn: (body: Partial<User>) => patch<User>('/auth/me', body), onSuccess: setUser });
  return (
    <section className="card space-y-3 p-4">
      <h2 className="font-semibold">{t('account.profile')}</h2>
      <p className="text-sm text-slate-500">{user!.email}</p>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); m.mutate({ name }); }}>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} aria-label={t('auth.name')} />
        <button className="btn-primary" disabled={!name.trim() || name === user!.name}>{t('common.save')}</button>
      </form>
      <label className="flex items-center gap-2 text-sm">{t('account.language')}
        <select className="input w-auto" value={i18n.language} onChange={(e) => m.mutate({ locale: e.target.value as 'vi' | 'en' })}>
          <option value="vi">Tiếng Việt</option>
          <option value="en">English</option>
        </select>
      </label>
      <ErrorBox error={m.error} />
    </section>
  );
}

function ChangePassword() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const schema = z.object({
    currentPassword: z.string().min(1, t('auth.required')),
    newPassword: z.string().min(8, t('auth.minPassword')).max(128),
    confirm: z.string(),
  }).refine((v) => v.newPassword === v.confirm, { path: ['confirm'], message: t('auth.mismatch') });
  type F = z.infer<typeof schema>;
  const { register, handleSubmit, reset, formState: { errors } } = useForm<F>({ resolver: zodResolver(schema) });
  const m = useMutation({
    mutationFn: ({ confirm: _c, ...v }: F) => post('/auth/change-password', v),
    onSuccess: () => { reset(); qc.invalidateQueries({ queryKey: qk.sessions }); qc.invalidateQueries({ queryKey: qk.securityEvents }); },
  });
  return (
    <section className="card p-4">
      <h2 className="mb-3 font-semibold">{t('account.changePassword')}</h2>
      <form className="grid gap-3 sm:grid-cols-3" onSubmit={handleSubmit((v) => m.mutate(v))} noValidate>
        <Field label={t('account.currentPassword')} error={errors.currentPassword?.message}>{(id) => <input id={id} type="password" autoComplete="current-password" className="input" {...register('currentPassword')} />}</Field>
        <Field label={t('account.newPassword')} error={errors.newPassword?.message}>{(id) => <input id={id} type="password" autoComplete="new-password" className="input" {...register('newPassword')} />}</Field>
        <Field label={t('auth.confirmPassword')} error={errors.confirm?.message}>{(id) => <input id={id} type="password" autoComplete="new-password" className="input" {...register('confirm')} />}</Field>
        <div className="sm:col-span-3">
          <ErrorBox error={m.error} />
          {m.isSuccess && <p className="mb-2 text-sm text-emerald-700">{t('account.passwordChanged')}</p>}
          <button className="btn-primary" disabled={m.isPending}>{t('account.changePassword')}</button>
        </div>
      </form>
    </section>
  );
}

function Sessions() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: qk.sessions, queryFn: () => get<Session[]>('/auth/sessions') });
  const refresh = () => { qc.invalidateQueries({ queryKey: qk.sessions }); qc.invalidateQueries({ queryKey: qk.securityEvents }); };
  const revoke = useMutation({ mutationFn: (id: string) => del(`/auth/sessions/${id}`), onSuccess: refresh });
  const revokeAll = useMutation({ mutationFn: () => del('/auth/sessions'), onSuccess: refresh });
  return (
    <section className="card p-4">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="font-semibold">{t('account.sessions')}</h2>
        {(q.data?.length ?? 0) > 1 && <button className="btn-ghost ml-auto text-xs text-red-600" onClick={() => revokeAll.mutate()}>{t('account.revokeOthers')}</button>}
      </div>
      {q.isLoading ? <PageLoader /> : (
        <ul className="divide-y divide-slate-100">
          {q.data?.map((s) => (
            <li key={s.id} className="flex items-center gap-3 py-2 text-sm">
              <div className="min-w-0 flex-1">
                <div className="truncate">{summarizeUA(s.userAgent)} {s.current && <span className="ml-1 rounded bg-emerald-100 px-1.5 text-xs text-emerald-700">{t('account.currentSession')}</span>}</div>
                <div className="text-xs text-slate-500">{s.ip} · {t('account.lastActive', { date: fmtDateTime(s.lastUsedAt) })}</div>
              </div>
              {!s.current && <button className="btn-ghost text-xs text-red-600" onClick={() => revoke.mutate(s.id)}>{t('account.revoke')}</button>}
            </li>
          ))}
        </ul>
      )}
      <ErrorBox error={revoke.error ?? revokeAll.error} />
    </section>
  );
}

function SecurityEvents() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: qk.securityEvents, queryFn: () => get<Page<AuditEntry>>('/auth/security-events?limit=20') });
  return (
    <section>
      <h2 className="mb-3 font-semibold">{t('account.securityEvents')}</h2>
      {q.data && <AuditList items={q.data.items} />}
    </section>
  );
}

function summarizeUA(ua: string | null) {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : ua.split(' ')[0];
  const os = /Windows/.test(ua) ? 'Windows' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /Linux/.test(ua) ? 'Linux' : '';
  return [browser, os].filter(Boolean).join(' · ');
}
