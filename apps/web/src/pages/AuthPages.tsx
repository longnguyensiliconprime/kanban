import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { z } from 'zod';
import { ErrorBox, Field, LangSwitch, Spinner } from '../components/ui';
import { post } from '../lib/api';
import { useAuth } from '../lib/auth';
import type { User } from '../lib/types';

function AuthShell({ title, children }: { title: string; children: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-gradient-to-br from-indigo-50 to-slate-100 px-4">
      <div className="absolute right-4 top-4"><LangSwitch /></div>
      <div className="mb-6 text-center">
        <div className="flex items-center justify-center gap-2 text-2xl font-bold text-indigo-700"><img src="/favicon.svg" alt="" className="h-8 w-8" />{t('app.name')}</div>
        <p className="mt-1 text-sm text-slate-500">{t('app.tagline')}</p>
      </div>
      <div className="card w-full max-w-sm p-6">
        <h1 className="mb-4 text-lg font-semibold">{title}</h1>
        {children}
      </div>
    </div>
  );
}

const useNextQuery = () => {
  const s = useLocation().search;
  return s ? s : '';
};

export function LoginPage() {
  const { t } = useTranslation();
  const { signIn } = useAuth();
  const schema = z.object({ email: z.email(t('auth.invalidEmail')), password: z.string().min(1, t('auth.required')) });
  const { register, handleSubmit, formState: { errors } } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });
  const m = useMutation({ mutationFn: (v: z.infer<typeof schema>) => post<{ accessToken: string; user: User }>('/auth/login', v), onSuccess: signIn });
  const next = useNextQuery();
  return (
    <AuthShell title={t('auth.login')}>
      <form className="space-y-4" onSubmit={handleSubmit((v) => m.mutate(v))} noValidate>
        <Field label={t('auth.email')} error={errors.email?.message}>{(id) => <input id={id} type="email" autoComplete="email" className="input" {...register('email')} />}</Field>
        <Field label={t('auth.password')} error={errors.password?.message}>{(id) => <input id={id} type="password" autoComplete="current-password" className="input" {...register('password')} />}</Field>
        <ErrorBox error={m.error} />
        <button className="btn-primary w-full" disabled={m.isPending}>{m.isPending && <Spinner />}{t('auth.login')}</button>
      </form>
      <p className="mt-4 text-center text-sm text-slate-600">{t('auth.noAccount')} <Link className="font-medium text-indigo-600" to={`/register${next}`}>{t('auth.register')}</Link></p>
    </AuthShell>
  );
}

export function RegisterPage() {
  const { t, i18n } = useTranslation();
  const { signIn } = useAuth();
  const schema = z.object({
    name: z.string().trim().min(1, t('auth.required')).max(80),
    email: z.email(t('auth.invalidEmail')),
    password: z.string().min(8, t('auth.minPassword')).max(128),
    confirm: z.string(),
  }).refine((v) => v.password === v.confirm, { path: ['confirm'], message: t('auth.mismatch') });
  type F = z.infer<typeof schema>;
  const { register, handleSubmit, formState: { errors } } = useForm<F>({ resolver: zodResolver(schema) });
  const m = useMutation({
    mutationFn: ({ confirm: _c, ...v }: F) => post<{ accessToken: string; user: User }>('/auth/register', { ...v, locale: i18n.language }),
    onSuccess: signIn,
  });
  const next = useNextQuery();
  return (
    <AuthShell title={t('auth.register')}>
      <form className="space-y-4" onSubmit={handleSubmit((v) => m.mutate(v))} noValidate>
        <Field label={t('auth.name')} error={errors.name?.message}>{(id) => <input id={id} autoComplete="name" className="input" {...register('name')} />}</Field>
        <Field label={t('auth.email')} error={errors.email?.message}>{(id) => <input id={id} type="email" autoComplete="email" className="input" {...register('email')} />}</Field>
        <Field label={t('auth.password')} error={errors.password?.message} hint={t('auth.passwordHint')}>{(id) => <input id={id} type="password" autoComplete="new-password" className="input" {...register('password')} />}</Field>
        <Field label={t('auth.confirmPassword')} error={errors.confirm?.message}>{(id) => <input id={id} type="password" autoComplete="new-password" className="input" {...register('confirm')} />}</Field>
        <ErrorBox error={m.error} />
        <button className="btn-primary w-full" disabled={m.isPending}>{m.isPending && <Spinner />}{t('auth.register')}</button>
      </form>
      <p className="mt-4 text-center text-sm text-slate-600">{t('auth.haveAccount')} <Link className="font-medium text-indigo-600" to={`/login${next}`}>{t('auth.login')}</Link></p>
    </AuthShell>
  );
}
