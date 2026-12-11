import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { ErrorBox, LangSwitch, PageLoader, Spinner } from '../components/ui';
import { get, post } from '../lib/api';
import { useAuth } from '../lib/auth';
import type { Role } from '../lib/types';

export function InvitePage() {
  const { token = '' } = useParams();
  const { t } = useTranslation();
  const { user, loading } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const preview = useQuery({
    queryKey: ['invite', token],
    queryFn: () => get<{ workspace: { id: string; name: string }; role: Role; valid: boolean }>(`/invites/${encodeURIComponent(token)}`),
  });
  const accept = useMutation({
    mutationFn: () => post<{ workspaceId: string }>(`/invites/${encodeURIComponent(token)}/accept`),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['workspaces'] }); nav(`/w/${r.workspaceId}`); },
  });
  const next = `?next=${encodeURIComponent(`/invite/${token}`)}`;

  return (
    <div className="flex min-h-dvh items-center justify-center bg-gradient-to-br from-indigo-50 to-slate-100 px-4">
      <div className="absolute right-4 top-4"><LangSwitch /></div>
      <div className="card w-full max-w-md p-6 text-center">
        <h1 className="mb-3 text-lg font-semibold">{t('invites.joinTitle')}</h1>
        {preview.isLoading || loading ? <PageLoader /> : !preview.data?.valid ? (
          <>
            <p className="text-sm text-red-600">{t('invites.invalid')}</p>
            <Link to="/" className="btn-secondary mt-5">{t('common.home')}</Link>
          </>
        ) : (
          <>
            <p className="text-sm text-slate-700">
              <Trans i18nKey="invites.joinAs" values={{ workspace: preview.data.workspace.name, role: t(`roles.${preview.data.role}`) }} components={{ b: <strong /> }} />
            </p>
            <p className="mt-1 text-xs text-slate-500">{t(`roleDesc.${preview.data.role}`)}</p>
            <div className="mt-5">
              {user ? (
                <>
                  <ErrorBox error={accept.error} />
                  <button className="btn-primary mt-2" onClick={() => accept.mutate()} disabled={accept.isPending}>{accept.isPending && <Spinner />}{t('invites.accept')}</button>
                </>
              ) : (
                <>
                  <p className="mb-3 text-sm text-slate-600">{t('invites.loginFirst')}</p>
                  <div className="flex justify-center gap-2">
                    <Link className="btn-primary" to={`/login${next}`}>{t('auth.login')}</Link>
                    <Link className="btn-secondary" to={`/register${next}`}>{t('auth.register')}</Link>
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
