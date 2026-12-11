import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ErrorBox, Modal, PageLoader } from '../components/ui';
import { get, post } from '../lib/api';
import { qk } from '../lib/queries';
import type { CardSummary } from '../lib/types';

export function ArchivedCardsModal({ open, onClose, boardId, onOpen }: { open: boolean; onClose: () => void; boardId: string; onOpen: (id: string) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: qk.archivedCards(boardId), queryFn: () => get<CardSummary[]>(`/boards/${boardId}/archived-cards`), enabled: open });
  const restore = useMutation({
    mutationFn: (id: string) => post(`/cards/${id}/restore`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.archivedCards(boardId) }); qc.invalidateQueries({ queryKey: qk.board(boardId) }); },
  });
  const board = qc.getQueryData<{ permissions: { canEdit: boolean } }>(qk.board(boardId));
  return (
    <Modal open={open} onClose={onClose} title={t('boards.archivedCards')}>
      <ErrorBox error={q.error ?? restore.error} />
      {q.isLoading ? <PageLoader /> : !q.data?.length ? <p className="text-sm text-slate-500">{t('boards.noArchivedCards')}</p> : (
        <ul className="divide-y divide-slate-100">
          {q.data.map((c) => (
            <li key={c.id} className="flex items-center gap-2 py-2 text-sm">
              <button className="min-w-0 flex-1 truncate text-left hover:text-indigo-700" onClick={() => onOpen(c.id)}>{c.title}</button>
              <span className="text-xs text-slate-400">{c.column?.name}</span>
              {board?.permissions.canEdit && <button className="btn-secondary text-xs" onClick={() => restore.mutate(c.id)}>{t('common.restore')}</button>}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
