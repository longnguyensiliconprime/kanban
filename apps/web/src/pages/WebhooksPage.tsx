import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, ErrorBox, Field, PageLoader, useConfirm } from '../components/ui';
import { fmtDateTime } from '../i18n';
import { del, get, patch, post } from '../lib/api';
import { qk } from '../lib/queries';
import type { DeliveryStatus, Page, Webhook, WebhookDelivery } from '../lib/types';
import { useWs } from './WorkspaceLayout';

const STATUS_STYLE: Record<DeliveryStatus, string> = {
  PENDING: 'bg-slate-100 text-slate-700',
  SUCCESS: 'bg-emerald-100 text-emerald-800',
  FAILED: 'bg-red-100 text-red-700',
};

function SecretBox({ secret, onClose }: { secret: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm" role="status">
      <p className="font-medium text-emerald-800">{t('webhooks.secretOnce')}</p>
      <div className="mt-2 flex gap-2">
        <code className="min-w-0 flex-1 truncate rounded bg-white px-2 py-1 font-mono text-xs" data-testid="webhook-secret">{secret}</code>
        <button className="btn-secondary text-xs" onClick={() => { navigator.clipboard?.writeText(secret); setCopied(true); }}>{copied ? t('common.copied') : t('common.copy')}</button>
        <button className="btn-ghost text-xs" onClick={onClose} aria-label={t('common.close')}>✕</button>
      </div>
    </div>
  );
}

function EventPicker({ all, value, onChange }: { all: string[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
      {all.map((e) => (
        <label key={e} className="flex items-center gap-1.5 text-xs">
          <input type="checkbox" checked={value.includes(e)} onChange={(ev) => onChange(ev.target.checked ? [...value, e] : value.filter((x) => x !== e))} />
          <code>{e}</code>
        </label>
      ))}
    </div>
  );
}

export function WebhooksPage() {
  const ws = useWs();
  const { t } = useTranslation();
  const qc = useQueryClient();
  const hooks = useQuery({ queryKey: qk.webhooks(ws.id), queryFn: () => get<Webhook[]>(`/workspaces/${ws.id}/webhooks`) });
  const events = useQuery({ queryKey: ['webhook-events'], queryFn: () => get<string[]>('/webhook-events'), staleTime: Infinity });
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [selected, setSelected] = useState<string[]>(['card.created', 'card.moved', 'comment.created']);
  const [secret, setSecret] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => post<Webhook>(`/workspaces/${ws.id}/webhooks`, { url, description, events: selected }),
    onSuccess: (h) => { setSecret(h.secret ?? null); setUrl(''); setDescription(''); qc.invalidateQueries({ queryKey: qk.webhooks(ws.id) }); },
  });

  if (ws.role !== 'OWNER' && ws.role !== 'ADMIN') return <EmptyState>{t('common.notFound')}</EmptyState>;
  return (
    <div className="space-y-6">
      <section className="card space-y-3 p-4">
        <h2 className="font-semibold">{t('webhooks.create')}</h2>
        <p className="text-xs text-slate-500">{t('webhooks.hint')}</p>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (url && selected.length) create.mutate(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('webhooks.url')}>{(id) => <input id={id} className="input" type="url" placeholder="https://example.com/hooks/taskflow" value={url} onChange={(e) => setUrl(e.target.value)} />}</Field>
            <Field label={t('webhooks.description')}>{(id) => <input id={id} className="input" maxLength={200} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
          </div>
          <div>
            <div className="label">{t('webhooks.events')}</div>
            {events.data && <EventPicker all={events.data} value={selected} onChange={setSelected} />}
          </div>
          <ErrorBox error={create.error} />
          <button className="btn-primary" disabled={!url || !selected.length || create.isPending}>{t('webhooks.create')}</button>
        </form>
        {secret && <SecretBox secret={secret} onClose={() => setSecret(null)} />}
      </section>

      {hooks.isLoading ? <PageLoader /> : !hooks.data?.length ? <EmptyState>{t('webhooks.none')}</EmptyState> : (
        <ul className="space-y-4">
          {hooks.data.map((h) => <WebhookItem key={h.id} hook={h} allEvents={events.data ?? []} />)}
        </ul>
      )}
    </div>
  );
}

function WebhookItem({ hook, allEvents }: { hook: Webhook; allEvents: string[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [events, setEvents] = useState(hook.events);
  const [secret, setSecret] = useState<string | null>(null);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: qk.webhooks(hook.workspaceId) });
    qc.invalidateQueries({ queryKey: qk.deliveries(hook.id) });
  };
  const update = useMutation({ mutationFn: (body: Partial<Webhook>) => patch(`/webhooks/${hook.id}`, body), onSuccess: () => { setEditing(false); refresh(); } });
  const remove = useMutation({ mutationFn: () => del(`/webhooks/${hook.id}`), onSuccess: refresh });
  const rotate = useMutation({ mutationFn: () => post<{ secret: string }>(`/webhooks/${hook.id}/rotate-secret`), onSuccess: (r) => setSecret(r.secret) });
  const ping = useMutation({ mutationFn: () => post(`/webhooks/${hook.id}/ping`), onSuccess: () => { setOpen(true); setTimeout(refresh, 800); } });
  return (
    <li className="card p-4" data-testid="webhook">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${hook.active ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'}`}>
              {hook.active ? t('webhooks.active') : t('webhooks.inactive')}
            </span>
            <code className="break-all text-sm">{hook.url}</code>
          </div>
          {hook.description && <p className="mt-1 text-sm text-slate-600">{hook.description}</p>}
          <p className="mt-1 text-xs text-slate-500">{hook.events.join(', ')}</p>
          {hook.stats && (
            <p className="mt-1 flex gap-2 text-xs">
              {(['SUCCESS', 'FAILED', 'PENDING'] as const).map((s) => hook.stats?.[s] ? <span key={s} className={`rounded px-1.5 ${STATUS_STYLE[s]}`}>{t(`webhooks.${s}`)}: {hook.stats[s]}</span> : null)}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          <button className="btn-ghost text-xs" onClick={() => update.mutate({ active: !hook.active })}>{hook.active ? t('webhooks.disable') : t('webhooks.enable')}</button>
          <button className="btn-ghost text-xs" onClick={() => setEditing((v) => !v)}>{t('common.edit')}</button>
          <button className="btn-ghost text-xs" onClick={() => ping.mutate()}>{t('webhooks.ping')}</button>
          <button className="btn-ghost text-xs" onClick={async () => { if (await confirm(t('webhooks.rotateConfirm'), false)) rotate.mutate(); }}>{t('webhooks.rotate')}</button>
          <button className="btn-ghost text-xs" onClick={() => setOpen((v) => !v)}>{t('webhooks.deliveries')} {open ? '▴' : '▾'}</button>
          <button className="btn-ghost text-xs text-red-600" onClick={async () => { if (await confirm(t('webhooks.deleteConfirm', { url: hook.url }))) remove.mutate(); }}>{t('common.delete')}</button>
        </div>
      </div>
      {editing && (
        <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
          <EventPicker all={allEvents} value={events} onChange={setEvents} />
          <button className="btn-primary text-xs" disabled={!events.length || update.isPending} onClick={() => update.mutate({ events })}>{t('webhooks.save')}</button>
        </div>
      )}
      <ErrorBox error={update.error ?? remove.error ?? rotate.error ?? ping.error} />
      {secret && <div className="mt-3"><SecretBox secret={secret} onClose={() => setSecret(null)} /></div>}
      {open && <Deliveries hookId={hook.id} />}
      {dialog}
    </li>
  );
}

function Deliveries({ hookId }: { hookId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useInfiniteQuery({
    queryKey: qk.deliveries(hookId),
    queryFn: ({ pageParam }) => get<Page<WebhookDelivery>>(`/webhooks/${hookId}/deliveries?limit=20${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (p) => p.nextCursor ?? undefined,
    refetchInterval: (query) => (query.state.data?.pages[0]?.items.some((d) => d.status === 'PENDING') ? 2000 : false),
  });
  const redeliver = useMutation({
    mutationFn: (id: string) => post(`/webhook-deliveries/${id}/redeliver`),
    onSuccess: () => setTimeout(() => qc.invalidateQueries({ queryKey: qk.deliveries(hookId) }), 500),
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="mt-3 border-t border-slate-100 pt-3">
      {q.isLoading ? <PageLoader /> : !items.length ? <p className="text-sm text-slate-500">{t('webhooks.noDeliveries')}</p> : (
        <ul className="divide-y divide-slate-100 text-sm">
          {items.map((d) => (
            <li key={d.id} className="py-2" data-testid="delivery">
              <details>
                <summary className="flex cursor-pointer flex-wrap items-center gap-2">
                  <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${STATUS_STYLE[d.status]}`}>{t(`webhooks.${d.status}`)}</span>
                  <code className="text-xs">{d.event}</code>
                  <span className="text-xs text-slate-500">{fmtDateTime(d.createdAt)}</span>
                  <span className="text-xs text-slate-500">{t('webhooks.attempts', { n: d.attempts })}</span>
                  {d.responseStatus != null && <span className="text-xs text-slate-500">HTTP {d.responseStatus}</span>}
                  {d.error && <span className="truncate text-xs text-red-600">{d.error}</span>}
                  {d.status === 'PENDING' && d.nextAttemptAt && <span className="text-xs text-slate-500">{t('webhooks.nextAttempt', { date: fmtDateTime(d.nextAttemptAt) })}</span>}
                  <button className="btn-ghost ml-auto px-2 py-0.5 text-xs" onClick={(e) => { e.preventDefault(); redeliver.mutate(d.id); }}>{t('webhooks.redeliver')}</button>
                </summary>
                <div className="mt-2 grid gap-2 md:grid-cols-2">
                  <div>
                    <div className="text-xs font-medium text-slate-500">{t('webhooks.payload')}</div>
                    <pre className="max-h-64 overflow-auto rounded bg-slate-900 p-2 text-[11px] text-slate-100">{JSON.stringify(d.payload, null, 2)}</pre>
                  </div>
                  <div>
                    <div className="text-xs font-medium text-slate-500">{t('webhooks.response')}</div>
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-slate-100 p-2 text-[11px]">{d.responseBody ?? '—'}</pre>
                  </div>
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
      <ErrorBox error={q.error ?? redeliver.error} />
      {q.hasNextPage && <button className="btn-ghost mt-2 text-xs" onClick={() => q.fetchNextPage()}>{t('common.more')}</button>}
    </div>
  );
}
