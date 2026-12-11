import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { z } from 'zod';
import { EmptyState, ErrorBox, Field, Modal, PageLoader, useConfirm } from '../components/ui';
import { del, post } from '../lib/api';
import { useBoards } from '../lib/queries';
import type { BoardSummary } from '../lib/types';
import { useWs } from './WorkspaceLayout';

export function BoardsPage() {
  const ws = useWs();
  const { t } = useTranslation();
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const q = useBoards(ws.id, archived);
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const invalidate = () => qc.invalidateQueries({ queryKey: ['workspace', ws.id, 'boards'] });
  const restore = useMutation({ mutationFn: (id: string) => post(`/boards/${id}/restore`), onSuccess: invalidate });
  const remove = useMutation({ mutationFn: (id: string) => del(`/boards/${id}`), onSuccess: invalidate });
  const canCreate = ws.role !== 'VIEWER';

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {canCreate && !archived && <button className="btn-primary" onClick={() => setCreating(true)}>+ {t('boards.create')}</button>}
        <button className="btn-ghost ml-auto text-sm" onClick={() => setArchived(!archived)}>{archived ? t('boards.showActive') : t('boards.showArchived')}</button>
      </div>
      <ErrorBox error={q.error ?? restore.error ?? remove.error} />
      {q.isLoading ? <PageLoader /> : !q.data?.length ? <EmptyState>{t('boards.empty')}</EmptyState> : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {q.data.map((b) => (
            <li key={b.id} className="card flex flex-col p-4">
              <Link to={`/b/${b.id}`} className="font-medium hover:text-indigo-700">{b.name}</Link>
              {b.description && <p className="mt-1 line-clamp-2 text-sm text-slate-500">{b.description}</p>}
              <div className="mt-auto flex flex-wrap items-center gap-2 pt-3 text-xs text-slate-500">
                <VisibilityTag b={b} />
                <span>{t('boards.cards', { count: b.cardCount })}</span>
                <span className="truncate">· {t('boards.by', { name: b.createdBy.name })}</span>
              </div>
              {archived && b.canManage && (
                <div className="mt-3 flex gap-2">
                  <button className="btn-secondary text-xs" onClick={() => restore.mutate(b.id)}>{t('common.restore')}</button>
                  <button className="btn-ghost text-xs text-red-600" onClick={async () => { if (await confirm(t('boards.deleteConfirm', { name: b.name }))) remove.mutate(b.id); }}>{t('common.delete')}</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <CreateBoardModal open={creating} onClose={() => setCreating(false)} wsId={ws.id} />
      {dialog}
    </div>
  );
}

function VisibilityTag({ b }: { b: Pick<BoardSummary, 'visibility'> }) {
  const { t } = useTranslation();
  return b.visibility === 'PRIVATE'
    ? <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-700">🔒 {t('boards.PRIVATE')}</span>
    : <span className="rounded bg-slate-100 px-1.5 py-0.5">👥 {t('boards.WORKSPACE')}</span>;
}

function CreateBoardModal({ open, onClose, wsId }: { open: boolean; onClose: () => void; wsId: string }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const schema = z.object({
    name: z.string().trim().min(1, t('auth.required')).max(100),
    description: z.string().max(2000),
    visibility: z.enum(['WORKSPACE', 'PRIVATE']),
  });
  type F = z.infer<typeof schema>;
  const { register, handleSubmit, formState: { errors }, reset } = useForm<F>({
    resolver: zodResolver(schema), defaultValues: { name: '', description: '', visibility: 'WORKSPACE' },
  });
  const m = useMutation({
    mutationFn: (v: F) => post<{ id: string }>(`/workspaces/${wsId}/boards`, { ...v, columns: t('boards.defaultColumns', { returnObjects: true }) }),
    onSuccess: (b) => { reset(); onClose(); nav(`/b/${b.id}`); },
  });
  return (
    <Modal open={open} onClose={onClose} title={t('boards.create')}>
      <form className="space-y-4" onSubmit={handleSubmit((v) => m.mutate(v))}>
        <Field label={t('boards.name')} error={errors.name?.message}>{(id) => <input id={id} className="input" autoFocus {...register('name')} />}</Field>
        <Field label={t('boards.description')}>{(id) => <textarea id={id} className="input" rows={2} {...register('description')} />}</Field>
        <fieldset>
          <legend className="label">{t('boards.visibility')}</legend>
          {(['WORKSPACE', 'PRIVATE'] as const).map((v) => (
            <label key={v} className="flex items-start gap-2 py-1 text-sm">
              <input type="radio" value={v} className="mt-1" {...register('visibility')} />
              <span><span className="font-medium">{t(`boards.${v}`)}</span><br /><span className="text-xs text-slate-500">{t(v === 'PRIVATE' ? 'boards.privateHint' : 'boards.workspaceHint')}</span></span>
            </label>
          ))}
        </fieldset>
        <ErrorBox error={m.error} />
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn-primary" disabled={m.isPending}>{t('common.create')}</button>
        </div>
      </form>
    </Modal>
  );
}
