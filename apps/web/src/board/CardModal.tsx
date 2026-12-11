import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MarkdownEditor, SafeMarkdown } from '../components/SafeMarkdown';
import { useToast } from '../components/toast';
import { Avatar, ErrorBox, Modal, PageLoader, useConfirm } from '../components/ui';
import { fmtDateTime } from '../i18n';
import { del, get, patch, post } from '../lib/api';
import { useAuth } from '../lib/auth';
import { qk } from '../lib/queries';
import { BoardEvent, getSocket, isOwnEcho } from '../lib/realtime';
import type { Board, CardDetail, Comment, Priority } from '../lib/types';
import { Attachments } from './Attachments';
import { isOverdue, PRIORITY_STYLE } from './CardItem';

const PRIORITIES: Priority[] = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'];
const toDateInput = (d: string | null) => (d ? new Date(d).toISOString().slice(0, 10) : '');

export function CardModal({ cardId, board, onClose }: { cardId: string; board: Board; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const q = useQuery({ queryKey: qk.card(cardId), queryFn: () => get<CardDetail>(`/cards/${cardId}`) });
  const card = q.data;
  const toast = useToast();
  const { user: me } = useAuth();
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [editingDesc, setEditingDesc] = useState(false);
  const titleFocused = useRef(false);
  /** Người khác vừa sửa thẻ trong lúc mình đang soạn mô tả. */
  const [remoteEdit, setRemoteEdit] = useState<string | null>(null);
  // Không ghi đè nội dung đang gõ dở khi dữ liệu thẻ được làm mới từ real-time.
  useEffect(() => {
    if (!card) return;
    if (!titleFocused.current) setTitle(card.title);
    if (!editingDesc) setDesc(card.description);
  }, [card, editingDesc]);
  useEffect(() => { if (!editingDesc) setRemoteEdit(null); }, [editingDesc]);

  const nameOf = (id: string | null) => board.assignableUsers.find((u) => u.id === id)?.name ?? t('realtime.someone');
  useEffect(() => {
    const s = getSocket();
    const onEvent = (e: BoardEvent) => {
      if (e.boardId !== board.id || isOwnEcho(e, me?.id)) return;
      const id = e.data.card?.id;
      if (id !== cardId) return;
      if (e.type === 'card.deleted') {
        toast({ tone: 'warning', title: t('realtime.cardDeleted', { name: nameOf(e.actorId) }) });
        onClose();
      } else if (e.type === 'card.updated' && e.data.changed?.includes('description')) {
        setRemoteEdit(nameOf(e.actorId));
      }
    };
    s.on('board:event', onEvent);
    return () => { s.off('board:event', onEvent); };
  });

  /** Báo cho chính mình khi lần lưu này đã ghi đè thay đổi của người khác. */
  const reportOverwrote = (r?: { overwrote?: { field: string; user: { name: string } }[] }) => {
    if (!r?.overwrote?.length) return;
    toast({
      tone: 'info',
      title: t('realtime.youOverwrote', {
        names: [...new Set(r.overwrote.map((o) => o.user.name))].join(', '),
        fields: r.overwrote.map((o) => t(`realtime.fields.${o.field}`, { defaultValue: o.field })).join(', '),
      }),
    });
  };

  const refresh = () => {
    qc.invalidateQueries({ queryKey: qk.card(cardId) });
    qc.invalidateQueries({ queryKey: qk.board(board.id) });
    qc.invalidateQueries({ queryKey: qk.archivedCards(board.id) });
  };
  // baseVersion = phiên bản mình đang nhìn → server phát hiện ghi đè (vẫn lưu, nhưng báo cho cả hai bên).
  const update = useMutation({
    mutationFn: (body: Record<string, unknown>) => patch<CardDetail>(`/cards/${cardId}`, { ...body, baseVersion: card?.version }),
    onSuccess: (r) => { reportOverwrote(r); setRemoteEdit(null); refresh(); },
  });
  const move = useMutation({
    mutationFn: (columnId: string) => post<{ overwrote?: [] }>(`/cards/${cardId}/move`, {
      columnId, index: board.columns.find((c) => c.id === columnId)?.cards.length ?? 0, baseVersion: card?.version,
    }),
    onSuccess: (r) => { reportOverwrote(r); refresh(); },
  });
  const archive = useMutation({ mutationFn: (arch: boolean) => post(`/cards/${cardId}/${arch ? 'archive' : 'restore'}`), onSuccess: refresh });
  const remove = useMutation({ mutationFn: () => del(`/cards/${cardId}`), onSuccess: () => { refresh(); onClose(); } });
  const err = update.error ?? move.error ?? archive.error ?? remove.error;

  const canEdit = !!card?.permissions.canEdit;
  const archived = !!card?.archivedAt;
  const editable = canEdit && !archived;

  return (
    <Modal open onClose={onClose} wide title={
      card ? (editable ? (
        <input className="w-full rounded border border-transparent px-1 py-0.5 text-base font-semibold hover:border-slate-200 focus:border-indigo-400 focus:outline-none"
          value={title} maxLength={200} aria-label={t('cards.title')} onChange={(e) => setTitle(e.target.value)}
          onFocus={() => { titleFocused.current = true; }}
          onBlur={() => { titleFocused.current = false; if (title.trim() && title !== card.title) update.mutate({ title }); else setTitle(card.title); }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      ) : <span className="break-words">{card.title}</span>) : t('common.loading')
    }>
      {q.isLoading ? <PageLoader /> : !card ? <ErrorBox error={q.error} /> : (
        <div className="grid gap-6 md:grid-cols-[1fr_220px]">
          <div className="min-w-0 space-y-5">
            {archived && <div className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">{t('cards.archived')}</div>}
            <ErrorBox error={err} />
            <section>
              <div className="mb-1 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-700">{t('cards.description')}</h3>
                {editable && !editingDesc && <button className="btn-ghost px-2 py-0.5 text-xs" onClick={() => setEditingDesc(true)}>{t('common.edit')}</button>}
              </div>
              {editingDesc ? (
                <div>
                  {remoteEdit && <div role="status" className="mb-2 rounded-md bg-amber-50 px-3 py-1.5 text-xs text-amber-800">{t('realtime.cardChangedWhileEditing', { name: remoteEdit })}</div>}
                  <MarkdownEditor value={desc} onChange={setDesc} rows={8}
                    labels={{ write: t('common.write'), preview: t('common.preview'), hint: t('common.markdownHint'), empty: t('cards.noDescription') }} />
                  <div className="mt-2 flex gap-2">
                    <button className="btn-primary text-xs" disabled={update.isPending} onClick={() => update.mutate({ description: desc }, { onSuccess: () => setEditingDesc(false) })}>{t('common.save')}</button>
                    <button className="btn-ghost text-xs" onClick={() => { setDesc(card.description); setEditingDesc(false); }}>{t('common.cancel')}</button>
                  </div>
                </div>
              ) : card.description.trim() ? <SafeMarkdown>{card.description}</SafeMarkdown> : <p className="text-sm text-slate-400">{t('cards.noDescription')}</p>}
            </section>
            <Attachments card={card} workspaceId={board.workspaceId} onChange={refresh} />
            <Comments card={card} onChange={refresh} />
          </div>

          <aside className="space-y-4 text-sm">
            <Prop label={t('cards.column')}>
              {editable ? (
                <select className="input" value={card.columnId} aria-label={t('cards.moveTo')} onChange={(e) => move.mutate(e.target.value)}>
                  {board.columns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              ) : <span>{card.column.name}</span>}
            </Prop>
            <Prop label={t('cards.assignee')}>
              {editable ? (
                <select className="input" value={card.assignee?.id ?? ''} aria-label={t('cards.assignee')} onChange={(e) => update.mutate({ assigneeId: e.target.value || null })}>
                  <option value="">{t('cards.unassigned')}</option>
                  {board.assignableUsers.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              ) : card.assignee ? <span className="flex items-center gap-2"><Avatar name={card.assignee.name} size="sm" />{card.assignee.name}</span> : <span className="text-slate-400">{t('cards.unassigned')}</span>}
            </Prop>
            <Prop label={t('cards.priority')}>
              {editable ? (
                <select className="input" value={card.priority} aria-label={t('cards.priority')} onChange={(e) => update.mutate({ priority: e.target.value })}>
                  {PRIORITIES.map((p) => <option key={p} value={p}>{t(`priority.${p}`)}</option>)}
                </select>
              ) : <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${PRIORITY_STYLE[card.priority]}`}>{t(`priority.${card.priority}`)}</span>}
            </Prop>
            <Prop label={t('cards.dueDate')}>
              {editable ? (
                <input type="date" className={`input ${isOverdue(card.dueDate) ? 'border-red-300 text-red-700' : ''}`} value={toDateInput(card.dueDate)} aria-label={t('cards.dueDate')}
                  onChange={(e) => update.mutate({ dueDate: e.target.value ? new Date(`${e.target.value}T12:00:00Z`).toISOString() : null })} />
              ) : <span className={isOverdue(card.dueDate) ? 'text-red-700' : ''}>{card.dueDate ? toDateInput(card.dueDate) : '—'}</span>}
            </Prop>
            <p className="text-xs text-slate-400">{t('cards.createdBy', { name: card.createdBy.name })}<br />{fmtDateTime(card.createdAt)}</p>
            {canEdit && (
              <div className="flex flex-col gap-2 border-t border-slate-100 pt-4">
                <button className="btn-secondary" onClick={() => archive.mutate(!archived)}>{archived ? t('common.restore') : `🗄 ${t('common.archive')}`}</button>
                {card.permissions.canDelete && (
                  <button className="btn-ghost text-red-600" onClick={async () => { if (await confirm(t('cards.deleteConfirm'))) remove.mutate(); }}>{t('common.delete')}</button>
                )}
              </div>
            )}
          </aside>
        </div>
      )}
      {dialog}
    </Modal>
  );
}

function Prop({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><div className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>{children}</div>;
}

function Comments({ card, onChange }: { card: CardDetail; onChange: () => void }) {
  const { t } = useTranslation();
  const [body, setBody] = useState('');
  const add = useMutation({ mutationFn: () => post(`/cards/${card.id}/comments`, { body }), onSuccess: () => { setBody(''); onChange(); } });
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold text-slate-700">{t('cards.comments')} ({card.comments.length})</h3>
      <ul className="space-y-3">
        {card.comments.map((c) => <CommentItem key={c.id} c={c} onChange={onChange} />)}
      </ul>
      {card.permissions.canComment && (
        <form className="mt-3" onSubmit={(e) => { e.preventDefault(); if (body.trim()) add.mutate(); }}>
          <MarkdownEditor value={body} onChange={setBody} rows={3} placeholder={t('cards.addComment')}
            labels={{ write: t('common.write'), preview: t('common.preview'), hint: t('common.markdownHint'), empty: '' }} />
          <ErrorBox error={add.error} />
          <button className="btn-primary mt-2 text-xs" disabled={!body.trim() || add.isPending}>{t('cards.send')}</button>
        </form>
      )}
    </section>
  );
}

function CommentItem({ c, onChange }: { c: Comment; onChange: () => void }) {
  const { t } = useTranslation();
  const { confirm, dialog } = useConfirm();
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(c.body);
  const save = useMutation({ mutationFn: () => patch(`/comments/${c.id}`, { body }), onSuccess: () => { setEditing(false); onChange(); } });
  const remove = useMutation({ mutationFn: () => del(`/comments/${c.id}`), onSuccess: onChange });
  return (
    <li className="flex gap-2" data-testid="comment">
      <Avatar name={c.author.name} size="sm" />
      <div className="min-w-0 flex-1 rounded-md bg-slate-50 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
          <span className="font-medium text-slate-700">{c.author.name}</span>
          <span>{fmtDateTime(c.createdAt)}</span>
          {c.updatedAt !== c.createdAt && <span>{t('cards.edited')}</span>}
          <span className="ml-auto flex gap-1">
            {c.canEdit && !editing && <button className="hover:text-slate-800" onClick={() => setEditing(true)}>{t('common.edit')}</button>}
            {c.canDelete && <button className="hover:text-red-600" onClick={async () => { if (await confirm(t('cards.deleteComment'))) remove.mutate(); }}>{t('common.delete')}</button>}
          </span>
        </div>
        {editing ? (
          <div className="mt-1">
            <textarea className="input text-sm" rows={3} value={body} onChange={(e) => setBody(e.target.value)} />
            <div className="mt-1 flex gap-1">
              <button className="btn-primary text-xs" disabled={!body.trim()} onClick={() => save.mutate()}>{t('common.save')}</button>
              <button className="btn-ghost text-xs" onClick={() => { setBody(c.body); setEditing(false); }}>{t('common.cancel')}</button>
            </div>
          </div>
        ) : <div className="mt-1"><SafeMarkdown>{c.body}</SafeMarkdown></div>}
        <ErrorBox error={save.error ?? remove.error} />
      </div>
      {dialog}
    </li>
  );
}
