import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm } from '../components/ui';
import { del, patch, post } from '../lib/api';
import { qk } from '../lib/queries';
import type { Column } from '../lib/types';
import { SortableCard } from './CardItem';

export function BoardColumn({ column, boardId, canEdit, onOpenCard, onError }: {
  column: Column; boardId: string; canEdit: boolean; onOpenCard: (id: string) => void; onError: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(column.name);
  const refresh = () => qc.invalidateQueries({ queryKey: qk.board(boardId) });
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({
    id: `col:${column.id}`,
    data: { type: 'column' },
    disabled: !canEdit,
  });

  const addCard = useMutation({
    mutationFn: () => post(`/columns/${column.id}/cards`, { title }),
    onSuccess: () => { setTitle(''); refresh(); },
    onError,
  });
  const rename = useMutation({ mutationFn: () => patch(`/columns/${column.id}`, { name }), onSuccess: () => { setRenaming(false); refresh(); }, onError });
  const remove = useMutation({ mutationFn: () => del(`/columns/${column.id}`), onSuccess: refresh, onError });

  return (
    <section
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`flex max-h-full w-[85vw] max-w-72 shrink-0 flex-col rounded-lg bg-slate-100 sm:w-72 ${isDragging ? 'opacity-50' : ''}`}
      data-testid="column"
      aria-label={column.name}
    >
      <header className="flex items-center gap-1 px-2.5 pb-1 pt-2">
        {renaming ? (
          <form className="flex flex-1 gap-1" onSubmit={(e) => { e.preventDefault(); if (name.trim()) rename.mutate(); }}>
            <input className="input py-0.5 text-sm" value={name} autoFocus maxLength={60} onChange={(e) => setName(e.target.value)}
              onBlur={() => { if (name.trim() && name !== column.name) rename.mutate(); else { setName(column.name); setRenaming(false); } }}
              onKeyDown={(e) => { if (e.key === 'Escape') { setName(column.name); setRenaming(false); } }} />
          </form>
        ) : (
          <h3
            className={`flex-1 truncate text-sm font-semibold text-slate-700 ${canEdit ? 'cursor-grab active:cursor-grabbing' : ''}`}
            {...attributes} {...listeners}
            onDoubleClick={() => canEdit && setRenaming(true)}
            title={column.name}
          >
            {column.name} <span className="font-normal text-slate-400">{column.cards.length}</span>
          </h3>
        )}
        {canEdit && !renaming && (
          <details className="relative">
            <summary className="btn-ghost list-none px-1.5 py-0.5 text-slate-500" aria-label="menu">⋯</summary>
            <div className="absolute right-0 z-10 mt-1 w-36 rounded-md border border-slate-200 bg-white py-1 text-sm shadow-lg">
              <button className="block w-full px-3 py-1.5 text-left hover:bg-slate-50" onClick={(e) => { (e.currentTarget.closest('details') as HTMLDetailsElement).open = false; setRenaming(true); }}>{t('columns.rename')}</button>
              <button className="block w-full px-3 py-1.5 text-left text-red-600 hover:bg-slate-50"
                onClick={async (e) => { (e.currentTarget.closest('details') as HTMLDetailsElement).open = false; if (await confirm(t('columns.deleteConfirm', { name: column.name }))) remove.mutate(); }}>
                {t('columns.delete')}
              </button>
            </div>
          </details>
        )}
      </header>
      <SortableContext items={column.cards.map((c) => `card:${c.id}`)} strategy={verticalListSortingStrategy}>
        <ul className="flex min-h-8 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
          {column.cards.map((card) => (
            <SortableCard key={card.id} card={card} disabled={!canEdit} onOpen={() => onOpenCard(card.id)} />
          ))}
        </ul>
      </SortableContext>
      {canEdit && (
        <div className="px-2 pb-2">
          {adding ? (
            <form onSubmit={(e) => { e.preventDefault(); if (title.trim()) addCard.mutate(); }}>
              <textarea className="input text-sm" rows={2} autoFocus value={title} maxLength={200} placeholder={t('cards.titlePlaceholder')}
                onChange={(e) => setTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (title.trim()) addCard.mutate(); }
                  if (e.key === 'Escape') setAdding(false);
                }} />
              <div className="mt-1 flex gap-1">
                <button className="btn-primary text-xs" disabled={!title.trim() || addCard.isPending}>{t('cards.add')}</button>
                <button type="button" className="btn-ghost text-xs" onClick={() => { setAdding(false); setTitle(''); }}>{t('common.cancel')}</button>
              </div>
            </form>
          ) : (
            <button className="btn-ghost w-full justify-start text-sm text-slate-500" onClick={() => setAdding(true)}>+ {t('cards.add')}</button>
          )}
        </div>
      )}
      {dialog}
    </section>
  );
}
