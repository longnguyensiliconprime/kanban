import { useMutation } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Outlet, useNavigate } from 'react-router';
import { post } from '../lib/api';
import { useAuth } from '../lib/auth';
import { getSocket } from '../lib/realtime';
import { useToast } from './toast';
import { Avatar, ErrorBox, LangSwitch } from './ui';

function VerifyBanner() {
  const { t } = useTranslation();
  const resend = useMutation({ mutationFn: () => post('/auth/resend-verification') });
  return (
    <div className="border-b border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 sm:px-5" data-testid="verify-banner">
      <span>{t('recovery.banner')}</span>{' '}
      {resend.isSuccess ? <span className="font-medium">{t('recovery.resent')}</span> : (
        <button className="font-medium text-indigo-700 underline disabled:opacity-50" disabled={resend.isPending} onClick={() => resend.mutate()}>{t('recovery.resend')}</button>
      )}
      <ErrorBox error={resend.error} />
    </div>
  );
}

interface Overwritten {
  boardId: string; cardId: string; cardTitle: string; by: { id: string; name: string } | null;
  fields: { field: string; yourValue: unknown; newValue: unknown }[];
}

/** Thông báo "thay đổi của bạn bị ghi đè" — nhận ở mọi trang, kèm giá trị cũ để chép lại. */
function OverwriteNotifications() {
  const { t } = useTranslation();
  const toast = useToast();
  const nav = useNavigate();
  useEffect(() => {
    const s = getSocket();
    const fmt = (v: unknown) => (v === null || v === undefined || v === '' ? '∅' : String(v).length > 120 ? `${String(v).slice(0, 120)}…` : String(v));
    const onOverwritten = (n: Overwritten) => {
      const fields = n.fields.map((f) => t(`realtime.fields.${f.field}`, { defaultValue: f.field })).join(', ');
      const mine = n.fields.map((f) => f.yourValue).filter((v) => typeof v === 'string' && v).join('\n');
      toast({
        tone: 'warning', duration: 15000,
        title: t('realtime.overwrittenTitle', { name: n.by?.name ?? t('realtime.someone') }),
        body: (
          <>
            <div>{t('realtime.overwrittenBody', { card: n.cardTitle, fields })}</div>
            {n.fields.map((f) => <div key={f.field} className="mt-1 text-xs text-slate-500">{t('realtime.yourValue', { value: fmt(f.yourValue) })}</div>)}
            <button className="mt-1 text-xs text-indigo-700 hover:underline" onClick={() => nav(`/b/${n.boardId}?card=${n.cardId}`)}>↗ {n.cardTitle}</button>
          </>
        ),
        action: mine ? { label: t('realtime.copyMine'), onClick: () => navigator.clipboard?.writeText(mine) } : undefined,
      });
    };
    s.on('card:overwritten', onOverwritten);
    return () => { s.off('card:overwritten', onOverwritten); };
  }, [t, toast, nav]);
  return null;
}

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
      {!user!.emailVerified && <VerifyBanner />}
      <OverwriteNotifications />
      <main className="flex min-h-0 flex-1 flex-col">
        <Outlet />
      </main>
    </div>
  );
}
